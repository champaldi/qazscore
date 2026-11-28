import { createClient } from "@supabase/supabase-js";
import { isPrivilegedKey } from "./guard";

// Only VITE_* variables reach the browser bundle. The anon/publishable key is meant to be public:
// RLS and the RPC grants protect the data. A service_role or secret key must never be used here.
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const configError: "missing" | "privileged" | null =
  !url || !key ? "missing" : isPrivilegedKey(key) ? "privileged" : null;

export const supabase = configError ? null : createClient(url!, key!);
