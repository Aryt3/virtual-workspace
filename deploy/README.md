# Deploying Virtual Workspace

One host with Docker and nginx.

1. Clone the repository and create `.env` from `.env.example`. For production also set:
   - `PUBLIC_URL=https://your.domain`
   - `POSTGRES_PASSWORD=` a long random value
   - `SIGNUP_CODE=` the invite code people need to create an account
   - `STARTER_PROJECT=true` to open on a first project with familiar tasks (default in this compose file)
   - `EXECUTION_PREVIEW_BIND` / `EXECUTION_PREVIEW_HOST` if agent previews should be reachable on a private
     address (for example a VPN address); by default they are only on the host's localhost
2. `docker compose -f docker-compose.prod.yml --env-file .env up -d --build`
3. Copy `deploy/nginx.conf` to `/etc/nginx/sites-available/`, set the server name, enable it and run
   `certbot --nginx -d your.domain`.

`DEV_MODE` is forced off by the compose file. Never turn it on for a public server: it lets any request
act as any user.

The backend talks to the host's Docker daemon to run agents. Anyone with an account can therefore run code on
the host and spend the Anthropic key, which is why sign-up needs the invite code.

Update: `git pull && docker compose -f docker-compose.prod.yml --env-file .env up -d --build`.
