/* Where the backend lives. Both values are public by design: what they can do
   is limited by the database rules in supabase/migrations.

   Leave this file as it is. Deployment fills it in from the repository
   variables SUPABASE_URL and SUPABASE_KEY (.github/workflows/deploy.yml), and
   `npm run dev` fills it in from the local stack. */
window.APP_CONFIG = { supabaseUrl: '', supabaseKey: '' };
