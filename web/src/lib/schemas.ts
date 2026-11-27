import { z } from "zod";

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "Must start with http:// or https://");

export const BriefSchema = z
  .object({
    product: z.string().trim().min(1).max(80),
    url: httpUrl,
    about: z.string().trim().max(500).default(""),
    objective: z.enum(["OUTCOME_TRAFFIC", "OUTCOME_SALES", "OUTCOME_AWARENESS"]),
    daily_budget: z.number().min(1).max(100_000),
    countries: z
      .array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use 2-letter country codes like US, IN, GB"))
      .min(1)
      .max(25),
    age_min: z.number().int().min(18).max(65),
    age_max: z.number().int().min(18).max(65),
    image_url: z.union([httpUrl, z.literal("")]).default(""),
    page_id: z.string().trim().min(1, "Pick the Facebook Page the ad runs as"),
    page_name: z.string().trim().default(""),
    pixel_id: z.string().trim().optional(),
  })
  .refine((b) => b.age_max >= b.age_min, { message: "age_max must be at least age_min", path: ["age_max"] })
  .refine((b) => b.objective !== "OUTCOME_SALES" || Boolean(b.pixel_id), {
    message: "Sales campaigns need your Meta Pixel ID",
    path: ["pixel_id"],
  });

export const DraftSchema = z.object({
  primary_text: z.string().trim().min(1).max(300),
  headline: z.string().trim().min(1).max(40),
  description: z.string().trim().max(30).default(""),
  call_to_action: z.enum(["SHOP_NOW", "LEARN_MORE", "SIGN_UP", "ORDER_NOW", "GET_OFFER", "BOOK_NOW"]),
});

export const GoalsSchema = z.object({
  target_cpa: z.number().positive().max(100_000),
  target_roas: z.number().positive().max(1000),
});
