import { Schema, model, type InferSchemaType } from "mongoose";
const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: { type: String, required: true },
    role: {
      type: String,
      enum: ["SHOPKEEPER", "CUSTOMER", "ADMIN"],
      default: "SHOPKEEPER",
    },
  },
  { timestamps: true },
);
export type UserDocument = InferSchemaType<typeof userSchema>;
export const User = model("User", userSchema);
