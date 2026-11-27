import type { Metadata } from "next";

import { LaunchStudio } from "@/components/launch-studio";

export const metadata: Metadata = { title: "Launch ads · Ballast" };

export default function LaunchPage() {
  return <LaunchStudio />;
}
