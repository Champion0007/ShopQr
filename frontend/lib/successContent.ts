export type SuccessContent = {
  type: "tip" | "fact" | "slogan";
  text: string;
};

export const SUCCESS_CONTENT: SuccessContent[] = [
  { type: "tip", text: "Scan. Send. Print." },
  { type: "slogan", text: "Less WhatsApp. More workflow." },
  { type: "tip", text: "Keep a digital backup of important certificates." },
  { type: "fact", text: "PDF helps preserve document layout across devices." },
  { type: "fact", text: "QR codes were originally developed for tracking automotive parts." },
  { type: "slogan", text: "Your files, ready when you are." },
  { type: "tip", text: "Upload all copies together to reduce follow-up calls." },
  { type: "fact", text: "Digital printing saves time, paper handling, and travel." },
];

export function pickSuccessContent(seed?: number): SuccessContent {
  const safeSeed = typeof seed === "number" && Number.isFinite(seed) ? seed : Date.now();
  const index = Math.abs(safeSeed % SUCCESS_CONTENT.length);
  return SUCCESS_CONTENT[index];
}
