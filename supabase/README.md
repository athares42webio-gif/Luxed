# Supabase setup

1. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` plus the project's public anon key. Do not use a service-role key in the frontend.
2. Run `migrations/20261201000000_supabase_auth_storage.sql` in the Supabase SQL Editor.
3. In **Authentication → URL Configuration**, set the site URL and add local (`http://localhost:5173`) and deployed app URLs to the redirect allow list.
4. Enable email/password sign-in. To enable Google sign-in, configure the Google provider in **Authentication → Providers** and add its redirect URI in Google Cloud.
5. Restart the Vite server after changing environment variables.

The migration creates a private `user-photos` bucket and a `photo_libraries` table. Row-level security policies restrict library records and media paths to the authenticated owner. The frontend stores only the Supabase URL and public anon key; authorization is enforced by the user's session and database/storage policies.

If a stored photo record points to a missing object, the app keeps the rest of the library available and marks that original as unavailable. Browser saves do not automatically delete unreferenced storage objects because concurrent tabs can otherwise remove media still in use; safe orphan cleanup should run through a coordinated server-side process.
