import { redirect } from "next/navigation";
import { getCurrentProfile } from "../../lib/auth";

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "client_user") redirect("/");

  return <>{children}</>;
}
