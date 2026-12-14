# Slate Hours
1. `echo "APP_PASSWORD=choose-a-long-password" > .env` (first password for user `admin`)
2. `docker compose up -d --build`
3. Open http://your-server:8080 and sign in as `admin`. Use HTTPS before exposing it.

Data: /data/slate.db. Daily backups (14 kept): /data/backups.
Copy them off the server: `docker compose cp slate-hours:/data/backups ./backups`
Changing APP_PASSWORD later does nothing; reset it under Logins.
