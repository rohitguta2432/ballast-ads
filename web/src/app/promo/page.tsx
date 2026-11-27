import type { Metadata } from "next";

import { Promo } from "@/components/promo";

export const metadata: Metadata = { title: "Ballast · promo", robots: { index: false } };

/** 1080×1350 promo scene. Open /promo?play=1 to watch, or render with `pnpm video`. */
export default function PromoPage() {
  return <Promo initialT={0} />;
}
