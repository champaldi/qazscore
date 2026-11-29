import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createMockClient } from "./devMock";
import { isPrivilegedKey } from "./guard";

// Only VITE_* variables reach the browser bundle. The anon/publishable key is meant to be public:
// RLS and the RPC grants protect the data. A service_role or secret key must never be used here.
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
// Dev server only: import.meta.env.DEV is false in `vite build`, so the mock is dropped from the bundle.
const mock = import.meta.env.DEV && import.meta.env.VITE_MOCK === "1";

export const configError: "missing" | "privileged" | null =
  mock ? null : !url || !key ? "missing" : isPrivilegedKey(key) ? "privileged" : null;

export const supabase: SupabaseClient | null = mock
  ? (createMockClient() as unknown as SupabaseClient)
  : configError ? null : createClient(url!, key!);
