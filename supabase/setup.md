# Supabase setup

The browser app uses the Supabase **publishable** key and Supabase Auth. Never put a database password, JWT signing secret, service-role key, or `sb_secret_...` key in this frontend or in Vercel's `VITE_` variables.

## 1. Configure the Supabase project

1. In the Supabase Dashboard, open **SQL Editor** and run [`schema.sql`](./schema.sql). This creates the library metadata table, a private media bucket with a 50 MiB per-file limit, and row-level access rules that restrict each account to its own rows and files.
2. In **Authentication → URL Configuration**, set the Site URL to the deployed HTTPS origin and add that origin to the redirect URL allowlist. Add `http://localhost:5173` for local development.
3. In **Authentication → Providers**, enable Email. Configure email confirmation and SMTP according to your preference.
4. In **Project Settings → API**, copy the Project URL and the Publishable key. Do not copy the Secret/service-role key.

## 2. Configure local development

Copy `.env.example` to `.env.local` and set:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-supabase-publishable-key
```

`.env.local` is ignored by Git. Restart the Vite dev server after changing environment variables.

## 3. Configure Vercel

In the Vercel project, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for Production and Preview, then redeploy. These two values are intentionally public browser configuration; database and signing secrets are not needed by this static app.

## 4. Sync devices

Open Backup settings on each device, create an account or sign in with the same account, then select **Sync with Supabase**. Sync uploads local media and downloads that account's cloud items. The app keeps a local IndexedDB copy as well. Media files are private and stored under that account's user ID. Face descriptors and person names remain on each device. Supabase Storage uploads are limited to 50 MiB per file by the SQL configuration.

Sync is manual. Permanent deletions and simultaneous edits to the same item are not propagated as tombstones or conflict-resolved automatically. Google Drive backup remains a separate option.

## Credential safety

The credentials previously pasted into chat include privileged database/signing credentials. Rotate the database password, JWT secret, and Supabase secret/service-role keys in the Supabase Dashboard. Do not reuse the exposed values. The publishable key is designed for browser use, but only with the row-level and Storage policies installed by `schema.sql`.
