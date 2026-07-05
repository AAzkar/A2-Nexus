import { notFound } from "next/navigation";
import { createClient } from "../../../../lib/supabase/server";
import { ShiftClient } from "./ShiftClient";

export default async function SitePage({
  params,
}: {
  params: Promise<{ siteId: string }>;
}) {
  const { siteId } = await params;
  const supabase = await createClient();

  // RLS (sites_select) returns nothing if this site isn't assigned to the
  // signed-in cleaner — indistinguishable from a bad id, which is correct:
  // don't leak whether some other site exists.
  const { data: site } = await supabase
    .from("sites")
    .select("id, name, address")
    .eq("id", siteId)
    .maybeSingle();

  if (!site) notFound();

  return <ShiftClient site={site} />;
}
