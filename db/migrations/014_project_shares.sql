-- 014_project_shares.sql
--
-- Read-only project sharing: an owner shares a hosted project with another
-- person by GitHub username, and that person can browse it. The share is keyed
-- on GitHub's numeric account id (as text, matching accounts."providerAccountId"),
-- not the login, so a rename on GitHub never moves or breaks a share, and an
-- invite made before the invitee ever signed in still resolves on their first
-- login. Token callers carry no GitHub account id, so shares never apply to them.
--
-- `role` exists only so an editor role later is a constraint change, not a
-- migration of shape.
--
-- Every statement uses IF NOT EXISTS so the file is safe to re-run.

create table if not exists project_shares (
  project_id          text        not null references graph_projects(id) on delete cascade,
  provider            text        not null default 'github',
  provider_account_id text        not null,   -- GitHub numeric id, as text (matches accounts."providerAccountId")
  login               text        not null,   -- as typed/returned at invite time, for display
  role                text        not null default 'viewer',
  invited_by          integer     not null references users(id) on delete cascade,
  created_at          timestamptz not null default now(),
  primary key (project_id, provider, provider_account_id),
  constraint project_shares_role_check check (role in ('viewer'))
);
create index if not exists project_shares_account_idx
  on project_shares (provider, provider_account_id);
