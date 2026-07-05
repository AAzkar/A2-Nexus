import { redirect } from "next/navigation";
import { getCurrentProfile } from "../lib/auth";

/** Routes a signed-in user to the surface matching their role. */
export default async function Home() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");

  switch (profile.role) {
    case "cleaner":
      redirect("/field");
    case "client_user":
      redirect("/portal");
    default:
      redirect("/console");
  }
}
