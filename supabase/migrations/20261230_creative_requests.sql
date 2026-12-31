-- Creative requests: one place where a strategist asks for static ads, approves
-- the brief, reviews the ads and downloads them. Ads are checked by the client
-- lead, then the strategist, then the client approves the whole batch at once.
-- Clients sign in too: run 20261230b_client_accounts.sql after this one.
--
--   profiles.is_strategist     may use Requests without the rest of the CRM.
--                              can_edit people have Requests already.
--   brand_request_options      audiences, tones and angles. They belong to the brand, a
--                              brand can have several, and a request picks one.
--   brand_products             products with photos and selling points, saved on
--                              the brand so they are written once.
--   brand_competitors          who the brand is up against
--   brand_request_owners       who is getting a brand file we still miss
--   creative_requests          one job: the form's answers and where the job is
--   creative_request_concepts  one idea in the brief, in versions A to E
--   creative_request_questions what the maker needs decided before making ads
--   creative_request_ads       one ad (concept + version). Never changes.
--   creative_request_rounds    one try at an ad. Round 1 is the QA report, 2 is
--                              "Version 2". Only ads sent back get another row.
--   creative_request_files     the finished file per size for one round
--   creative_request_comments  every comment is its own row, so two people
--                              reviewing at once never overwrite each other
--
-- Progress is always counted from these rows, never typed in.
-- Nothing here changes existing Moments, BFCM, Evergreen or 2.0 tables.
--
-- Safe to re-run. Run in the Supabase SQL editor:
-- https://supabase.com/dashboard/project/mhizyjlvqrhwzjqywiwz/sql/new
--
-- To give someone Requests only, after they exist in Supabase Auth:
--   UPDATE public.profiles SET is_strategist = TRUE WHERE email = '...';

BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_strategist BOOLEAN NOT NULL DEFAULT FALSE;

-- ── saved on the brand ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.brand_request_options (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id   UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('audience', 'tone', 'angle')),
  name       TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  body       TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brand_request_options_brand_idx ON public.brand_request_options (brand_id, kind, created_at);

CREATE TABLE IF NOT EXISTS public.brand_products (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id   UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  url        TEXT,
  price      TEXT,
  -- Image URLs, best first.
  photos     JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(photos) = 'array'),
  -- [{ "feature": "...", "benefit": "..." }]
  points     JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(points) = 'array'),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_products_name_uniq ON public.brand_products (brand_id, lower(btrim(name)));

-- Who the brand is up against. Their ads show in the form's Inspiration step.
CREATE TABLE IF NOT EXISTS public.brand_competitors (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id   UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_competitors_name_uniq ON public.brand_competitors (brand_id, lower(btrim(name)));

-- No request can start until the brand has its guidelines, DNA, logo and product
-- photos. This says who is getting a missing one: a person, or 'client'.
CREATE TABLE IF NOT EXISTS public.brand_request_owners (
  brand_id   UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  item       TEXT NOT NULL CHECK (length(item) BETWEEN 1 AND 40),
  owner      TEXT NOT NULL CHECK (length(owner) BETWEEN 1 AND 40),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, item)
);

-- ── the job ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.creative_requests (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id       UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  title          TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'brief', 'brief_review', 'making', 'lead_review', 'ads_review', 'client_review', 'done')),
  -- The form as the strategist left it.
  answers        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  -- Audience, tone and products copied in when it is sent, so editing them on
  -- the brand later never changes a job already running.
  snapshot       JSONB,
  ad_count       INTEGER CHECK (ad_count IS NULL OR ad_count BETWEEN 1 AND 100),
  sizes          TEXT[] NOT NULL DEFAULT '{}',
  due_date       DATE,
  file_prefix    TEXT,
  strategist_id  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  maker_id       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- The client lead checks the ads before the strategist does. A person, not a role.
  lead_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  current_round  INTEGER NOT NULL DEFAULT 1 CHECK (current_round >= 1),
  sent_at        TIMESTAMPTZ,
  brief_sent_at  TIMESTAMPTZ,
  brief_approved_at TIMESTAMPTZ,
  ads_sent_at    TIMESTAMPTZ,
  -- When the client lead passed this round on to the strategist.
  lead_passed_at TIMESTAMPTZ,
  -- The client says yes to the whole batch. A name: clients have no profile.
  client_approved_by TEXT,
  done_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creative_requests_status_idx ON public.creative_requests (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS creative_requests_brand_idx ON public.creative_requests (brand_id);
-- Two jobs never hand over files with the same names.
CREATE UNIQUE INDEX IF NOT EXISTS creative_requests_prefix_uniq
  ON public.creative_requests (lower(file_prefix)) WHERE file_prefix IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.creative_request_concepts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      UUID NOT NULL REFERENCES public.creative_requests(id) ON DELETE CASCADE,
  n               INTEGER NOT NULL CHECK (n BETWEEN 1 AND 100),
  versions        TEXT[] NOT NULL DEFAULT ARRAY['A', 'B'],
  name            TEXT NOT NULL DEFAULT '',
  why             TEXT NOT NULL DEFAULT '',
  reference_url   TEXT,
  reference_label TEXT NOT NULL DEFAULT '',
  take            TEXT NOT NULL DEFAULT '',
  change          TEXT NOT NULL DEFAULT '',
  notes           TEXT NOT NULL DEFAULT '',
  headline_a      TEXT NOT NULL DEFAULT '',
  headline_b      TEXT NOT NULL DEFAULT '',
  headline_c      TEXT NOT NULL DEFAULT '',
  headline_d      TEXT NOT NULL DEFAULT '',
  headline_e      TEXT NOT NULL DEFAULT '',
  small_text      TEXT NOT NULL DEFAULT '',
  button          TEXT NOT NULL DEFAULT '',
  photo_url       TEXT,
  -- Where the words sit in the sketch the app draws from the copy above.
  layout          TEXT NOT NULL DEFAULT 'top' CHECK (layout IN ('top', 'bottom', 'left', 'right', 'photo')),
  review          TEXT CHECK (review IS NULL OR review IN ('ok', 'fix')),
  reviewed_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at     TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (request_id, n)
);

CREATE TABLE IF NOT EXISTS public.creative_request_questions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  UUID NOT NULL REFERENCES public.creative_requests(id) ON DELETE CASCADE,
  question    TEXT NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 1000),
  answer      TEXT CHECK (answer IS NULL OR length(answer) <= 4000),
  answered_by TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creative_request_questions_req_idx ON public.creative_request_questions (request_id, created_at);

CREATE TABLE IF NOT EXISTS public.creative_request_ads (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.creative_requests(id) ON DELETE CASCADE,
  concept_id UUID NOT NULL REFERENCES public.creative_request_concepts(id) ON DELETE CASCADE,
  version    TEXT NOT NULL CHECK (version IN ('A', 'B', 'C', 'D', 'E')),
  UNIQUE (concept_id, version)
);
CREATE INDEX IF NOT EXISTS creative_request_ads_req_idx ON public.creative_request_ads (request_id);

CREATE TABLE IF NOT EXISTS public.creative_request_rounds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  UUID NOT NULL REFERENCES public.creative_requests(id) ON DELETE CASCADE,
  ad_id       UUID NOT NULL REFERENCES public.creative_request_ads(id) ON DELETE CASCADE,
  round       INTEGER NOT NULL CHECK (round >= 1),
  -- [{ "q": "Are the words right?", "pass": true, "note": "..." }]
  checks      JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array'),
  -- Three people look at an ad, in this order. Each answer is kept on its own.
  lead_review TEXT CHECK (lead_review IS NULL OR lead_review IN ('ok', 'fix')),
  lead_reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  review      TEXT CHECK (review IS NULL OR review IN ('ok', 'fix')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  -- Set only when the client sends this ad back: 'fix' to change it, 'reject' to
  -- start it over. Their yes is for the whole batch.
  client_review TEXT CHECK (client_review IS NULL OR client_review IN ('fix', 'reject')),
  UNIQUE (ad_id, round)
);
CREATE INDEX IF NOT EXISTS creative_request_rounds_req_idx ON public.creative_request_rounds (request_id, round);

CREATE TABLE IF NOT EXISTS public.creative_request_files (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  UUID NOT NULL REFERENCES public.creative_requests(id) ON DELETE CASCADE,
  round_id    UUID NOT NULL REFERENCES public.creative_request_rounds(id) ON DELETE CASCADE,
  size        TEXT NOT NULL CHECK (size IN ('4:5', '9:16', '1:1', '16:9')),
  path        TEXT NOT NULL,
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (round_id, size)
);
CREATE INDEX IF NOT EXISTS creative_request_files_req_idx ON public.creative_request_files (request_id);

-- About one concept, one round of an ad, or (both empty) the whole job.
CREATE TABLE IF NOT EXISTS public.creative_request_comments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  UUID NOT NULL REFERENCES public.creative_requests(id) ON DELETE CASCADE,
  concept_id  UUID REFERENCES public.creative_request_concepts(id) ON DELETE CASCADE,
  round_id    UUID REFERENCES public.creative_request_rounds(id) ON DELETE CASCADE,
  body        TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  author_id   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  -- The spot a client marked on the picture: { "size": "4:5", "x": 0.5, "y": 0.5 }
  pin         JSONB,
  -- Written by the client. Only these are ever shown back to the client.
  from_client BOOLEAN NOT NULL DEFAULT FALSE,
  -- What whoever fixed the ad says they did about it. The ad can't be sent on without it.
  reply       TEXT CHECK (reply IS NULL OR length(btrim(reply)) BETWEEN 1 AND 2000),
  reply_by    TEXT,
  -- When the client's words were last read for rules (lib/brands/learn-rules.ts).
  rules_read_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (concept_id IS NULL OR round_id IS NULL)
);
CREATE INDEX IF NOT EXISTS creative_request_comments_req_idx ON public.creative_request_comments (request_id, created_at);

-- Which note on a request a client rule came from.
ALTER TABLE public.client_rule_mentions ADD COLUMN IF NOT EXISTS request_comment_id UUID
  REFERENCES public.creative_request_comments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_client_rule_mentions_request_comment ON public.client_rule_mentions (request_comment_id);

-- ── access ───────────────────────────────────────────────────────────────
-- Same posture as the rest of the app: signed-in users read and write, the app
-- decides who may change what (lib/requests/access.ts). No anon access.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['brand_request_options', 'brand_products', 'brand_competitors', 'brand_request_owners', 'creative_requests',
    'creative_request_concepts', 'creative_request_questions', 'creative_request_ads',
    'creative_request_rounds', 'creative_request_files', 'creative_request_comments'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "auth_all_%s" ON public.%I', t, t);
    EXECUTE format('CREATE POLICY "auth_all_%s" ON public.%I FOR ALL TO authenticated USING (true) WITH CHECK (true)', t, t);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
