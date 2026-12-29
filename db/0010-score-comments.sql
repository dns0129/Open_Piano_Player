-- Public discussions belong to the identity service. The private library role
-- cannot access them, and the public author identifier is independent of user_id.
CREATE TABLE qinban_identity.score_comment_authors (
  user_id uuid PRIMARY KEY REFERENCES qinban_identity.users(id) ON DELETE CASCADE,
  author_id uuid UNIQUE NOT NULL,
  muted boolean NOT NULL DEFAULT false
);

CREATE TABLE qinban_identity.score_comments (
  id uuid PRIMARY KEY,
  author_id uuid NOT NULL REFERENCES qinban_identity.score_comment_authors(author_id) ON DELETE CASCADE,
  score_id text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at timestamptz NOT NULL
);
CREATE INDEX score_comments_public ON qinban_identity.score_comments(score_id,created_at DESC,id DESC);
CREATE INDEX score_comments_author ON qinban_identity.score_comments(author_id);
CREATE INDEX score_comments_review ON qinban_identity.score_comments(status,created_at DESC,id DESC);

CREATE TABLE qinban_identity.score_comment_blocks (
  user_id uuid NOT NULL REFERENCES qinban_identity.users(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES qinban_identity.score_comment_authors(author_id) ON DELETE CASCADE,
  PRIMARY KEY(user_id,author_id)
);
CREATE INDEX score_comment_blocks_author ON qinban_identity.score_comment_blocks(author_id);

CREATE TABLE qinban_identity.score_comment_reports (
  comment_id uuid NOT NULL REFERENCES qinban_identity.score_comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES qinban_identity.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('spam','abuse','privacy','other')),
  resolved boolean NOT NULL DEFAULT false,
  PRIMARY KEY(comment_id,user_id)
);
CREATE INDEX score_comment_reports_user ON qinban_identity.score_comment_reports(user_id);
CREATE INDEX score_comment_reports_open ON qinban_identity.score_comment_reports(comment_id) WHERE NOT resolved;

-- Retain the request digest for retries and rate checks, even after a comment
-- is deleted. Never retain a copy of deleted text in the receipts.
CREATE TABLE qinban_identity.score_comment_receipts (
  user_id uuid NOT NULL REFERENCES qinban_identity.users(id) ON DELETE CASCADE,
  key_hash text NOT NULL,
  operation text NOT NULL,
  request_hash text NOT NULL,
  result_id uuid,
  created_at timestamptz NOT NULL,
  PRIMARY KEY(user_id,key_hash)
);
CREATE INDEX score_comment_receipts_user ON qinban_identity.score_comment_receipts(user_id,operation,created_at);
CREATE INDEX score_comment_receipts_expiry ON qinban_identity.score_comment_receipts(created_at);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['score_comment_authors','score_comments','score_comment_blocks',
    'score_comment_reports','score_comment_receipts'] LOOP
    EXECUTE format('ALTER TABLE qinban_identity.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE qinban_identity.%I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('CREATE POLICY identity_service ON qinban_identity.%I TO qinban_identity USING (true) WITH CHECK (true)',table_name);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON qinban_identity.%I TO qinban_identity',table_name);
  END LOOP;
END $$;
