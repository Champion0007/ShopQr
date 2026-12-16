import { Schema, model, type InferSchemaType } from "mongoose";
const pricingSchema = new Schema(
  {
    blackWhitePerPage: { type: Number, required: true, min: 0 },
    colourPerPage: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);
const shopSchema = new Schema(
  {
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    shopName: { type: String, required: true, trim: true, maxlength: 120 },
    ownerName: { type: String, required: true, trim: true, maxlength: 100 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    address: { type: String, required: true, trim: true, maxlength: 250 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    state: { type: String, required: true, trim: true, maxlength: 80 },
    pincode: { type: String, required: true, trim: true, maxlength: 10 },
    logo: { type: String },
    pricing: { type: pricingSchema, required: true },
    publicShopCode: { type: String, required: true, unique: true, index: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export type ShopDocument = InferSchemaType<typeof shopSchema>;
export const Shop = model("Shop", shopSchema);
