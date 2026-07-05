import { redirect } from "next/navigation";
import { getCurrentProfile } from "../../lib/auth";

export default async function FieldLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "cleaner") redirect("/");

  return <>{children}</>;
}
