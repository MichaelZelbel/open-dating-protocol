CREATE TABLE public.neighbourhoods (
  code text PRIMARY KEY,
  state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON TABLE public.neighbourhoods TO service_role;
REVOKE ALL ON TABLE public.neighbourhoods FROM anon, authenticated;
ALTER TABLE public.neighbourhoods ENABLE ROW LEVEL SECURITY;