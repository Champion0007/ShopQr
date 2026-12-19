import type { NextFunction, Request, Response } from "express";
import type { StorageEngine } from "multer";

export class AggregateUploadSizeError extends Error {
  readonly code = "LIMIT_TOTAL_FILE_SIZE";

  constructor() {
    super("Aggregate upload size limit exceeded");
    this.name = "AggregateUploadSizeError";
  }
}

export class PerFileUploadSizeError extends Error {
  readonly code = "LIMIT_FILE_SIZE";

  constructor() {
    super("Per-file upload size limit exceeded");
    this.name = "PerFileUploadSizeError";
  }
}

export class AggregateMemoryStorage implements StorageEngine {
  private readonly usage = new WeakMap<Request, { bytes: number }>();

  constructor(
    private readonly maxAggregateBytes: number,
    private readonly maxFileBytes: number,
  ) {}

  _handleFile(
    req: Request,
    file: Express.Multer.File,
    callback: (error?: any, info?: Partial<Express.Multer.File>) => void,
  ) {
    const usage = this.usage.get(req) ?? { bytes: 0 };
    this.usage.set(req, usage);
    const chunks: Buffer[] = [];
    let fileBytes = 0;
    let settled = false;
    let aggregateExceeded = false;
    let fileExceeded = false;

    const finish = (error?: Error, info?: Partial<Express.Multer.File>) => {
      if (settled) return;
      settled = true;
      callback(error, info);
    };

    file.stream.on("data", (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      fileBytes += data.length;
      usage.bytes += data.length;
      if (fileBytes > this.maxFileBytes) fileExceeded = true;
      if (usage.bytes > this.maxAggregateBytes) {
        aggregateExceeded = true;
        return;
      }
      if (!aggregateExceeded && !fileExceeded) chunks.push(data);
    });
    file.stream.once("error", (error: Error) => finish(error));
    file.stream.once("end", () => {
      if (aggregateExceeded) finish(new AggregateUploadSizeError());
      else if (fileExceeded) finish(new PerFileUploadSizeError());
      else finish(undefined, { buffer: Buffer.concat(chunks), size: fileBytes });
    });
  }

  _removeFile(
    _req: Request,
    file: Express.Multer.File,
    callback: (error: Error | null) => void,
  ) {
    delete (file as { buffer?: Buffer }).buffer;
    callback(null);
  }
}

export function createUploadConcurrencyGate(limit: number) {
  let activeRequests = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    if (activeRequests >= limit) {
      res.set("Retry-After", "2");
      return res.status(503).json({
        success: false,
        message: "Document upload capacity is busy. Please retry shortly.",
      });
    }

    activeRequests += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeRequests -= 1;
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
}

export function createUploadRequestSizeGuard(maxBytes: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const contentLength = req.get("content-length");
    if (contentLength === undefined) return next();
    if (!/^\d+$/.test(contentLength)) {
      return res.status(400).json({ success: false, message: "Invalid upload size header" });
    }
    if (Number(contentLength) > maxBytes) {
      return res.status(413).json({
        success: false,
        message: `Total upload must be no larger than ${Math.floor(maxBytes / (1024 * 1024))} MB`,
      });
    }
    return next();
  };
}
