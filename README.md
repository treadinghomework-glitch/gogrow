# GoForGrow - Task Management & Real-Time Alert Engine

**Version:** 1.1.0  
**Status:** ✅ Production Ready  
**Domain:** https://app.giftssotre.com

---

## 📋 Quick Start

### Local Development
```bash
npm install
npm run dev
```
The development server runs at `http://localhost:3000` (or the `PORT` you set).

### Local dashboard shortcut
Run `npm run dashboard` or double-click `open-dashboard.bat`. It starts the production server if needed and opens `http://localhost:3000/` (or the configured `PORT`). The first launch builds the frontend if it is missing.

### Production Deployment
```bash
npm install
npm run build
npm start
```
The production server serves the frontend from `dist/`; build it before starting.

---

## 🚀 Deployment Options

### Option 1: Hostinger Cloud Startup
1. Upgrade to Cloud Startup plan (₹649/month)
2. SSH into server: `ssh user@server`
3. Navigate to app folder: `cd /public_html/taskinstaller`
4. Install, build & start: `npm install && npm run build && npm start`

### Option 2: Google Cloud Run (Recommended - FREE)
```bash
# Build Docker image
docker build -t goforgrow .

# Deploy to Cloud Run
gcloud run deploy goforgrow \
  --image gcr.io/YOUR-PROJECT/goforgrow \
  --platform managed \
  --region us-central1
```

### Option 3: Render.com (Simplest - FREE)
1. Push code to GitHub
2. Connect Render to your GitHub repository
3. Create new Web Service
4. Set build command: `npm install && npm run build`
5. Set start command: `npm start`

---

## 📁 Project Structure

```
taskinstaller/
├── src/                 # React source code
├── server/             # Express.js backend
├── dist/               # Generated production frontend build
├── data/               # SQLite database
├── public/             # Static assets
├── package.json        # Dependencies & scripts
├── tsconfig.json       # TypeScript config
├── vite.config.ts      # Vite build config
├── .env               # Environment variables
└── tests/             # Test files
```

---

## ✨ Features

✅ **User Authentication** - Secure login system  
✅ **Task Management** - Create, read, update, delete tasks  
✅ **Real-Time Alerts** - Instant notifications  
✅ **Team Collaboration** - Multi-user support  
✅ **WebSocket Support** - Live updates  
✅ **Database Persistence** - SQLite integration  
✅ **Email Notifications** - Automated emails  
✅ **Advanced Filtering** - Sort and filter tasks  
✅ **Responsive Design** - Works on all devices  
✅ **PWA Support** - Offline capability  

---

## 🛠️ Technology Stack

- **Frontend:** React 19 + TypeScript + Vite
- **Backend:** Express.js + Node.js
- **Database:** SQLite
- **Real-time:** WebSocket (`ws`)
- **Styling:** TailwindCSS
- **Build:** Vite + esbuild
- **Package manager:** npm (`package-lock.json` is used by CI)

---

## 📊 Performance

- The dashboard is loaded first; other views are split into separate frontend chunks.
- Workspace updates coalesce concurrent refreshes. Alert-only updates avoid reloading task history, and task history remains available on demand.
- API responses are compressed when supported by the client. Versioned production assets use immutable caching; the entry page and service-worker files are revalidated.
- The build also generates Brotli and gzip variants of text assets; the production server serves them without compressing on every request.
- SQLite uses WAL and indexes for workspace visibility, notifications, and reminders. User lookup batches connection checks instead of querying once per match.
- Run `npm run lint`, `npm test`, and `npm run build` to verify changes. The integration tests exercise workspace sync and visibility with 1,200 tasks.

---

## 🔧 Configuration

### Environment Variables (.env)
```env
NODE_ENV=production
PORT=3000
PULSEGRID_DB_PATH=./data/pulsegrid.db
```
For optional integrations, see [.env.example](.env.example). The server also supports `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for password recovery, and `GEMINI_API_KEY` for AI features.

### Database
- Default location: `./data/pulsegrid.db`
- Type: SQLite3
- Auto-initialized on startup
- Optional backup: `npm run backup` (set `PULSEGRID_BACKUP_DIR` or `PULSEGRID_BACKUP_RETENTION_DAYS` to override the defaults).

---

## 🚀 Deployment Checklist

- [x] Code optimized for production
- [x] Frontend build generated in `dist/`
- [x] All features implemented
- [x] Database configured
- [x] Documentation cleaned
- [x] Ready for deployment

---

## 📞 Support

For deployment help, refer to:
- **Google Cloud:** https://cloud.google.com/run/docs
- **Hostinger:** https://www.hostinger.com/tutorials
- **Render:** https://render.com/docs

---

## 🎯 Next Steps

1. **Choose deployment platform** (Hostinger, Google Cloud, or Render)
2. **Configure environment variables**
3. **Deploy backend server**
4. **Test all features**
5. **Monitor performance**

---

**Last Updated:** 2026-12-20  
**Application:** GoForGrow - Task Management System  
**Status:** ✅ Optimized & Ready for Deployment
