const http=require('http'),fs=require('fs'),crypto=require('crypto'),{DatabaseSync}=require('node:sqlite');
const DIR=process.env.DATA_DIR||'/data',PASS=process.env.APP_PASSWORD;
if(!PASS){console.error('Set APP_PASSWORD');process.exit(1)}
fs.mkdirSync(DIR+'/backups',{recursive:true});
const db=new DatabaseSync(DIR+'/slate.db');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT UNIQUE,salt BLOB,hash BLOB,version INTEGER DEFAULT 0,doc TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY,user INTEGER,at TEXT,doc TEXT);
CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY,user INTEGER,day TEXT,name TEXT,data BLOB);`);
const q=(s,...a)=>db.prepare(s).get(...a),all=(s,...a)=>db.prepare(s).all(...a),run=(s,...a)=>db.prepare(s).run(...a);
const seen=new Map();
function setUser(name,pass){const salt=crypto.randomBytes(16);
  run('INSERT INTO users(name,salt,hash) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET salt=excluded.salt,hash=excluded.hash',name,salt,crypto.scryptSync(pass,salt,32));seen.clear()}
if(!q("SELECT 1 FROM users WHERE name='admin'")){setUser('admin',PASS);
  if(fs.existsSync(DIR+'/data-v2.json'))run("UPDATE users SET doc=? WHERE name='admin'",fs.readFileSync(DIR+'/data-v2.json','utf8'))}
function login(h=''){if(seen.has(h))return seen.get(h);
  const s=Buffer.from(h.slice(6),'base64').toString(),i=s.indexOf(':'),u=q('SELECT id,name,salt,hash FROM users WHERE name=?',s.slice(0,i));
  if(!u||!crypto.timingSafeEqual(crypto.scryptSync(s.slice(i+1),u.salt,32),u.hash))return;
  seen.set(h,u);return u}
function backup(){const f=`${DIR}/backups/${new Date().toISOString().slice(0,10)}.db`;
  try{if(!fs.existsSync(f))db.exec(`VACUUM INTO '${f.replace(/'/g,"''")}'`);
  for(const old of fs.readdirSync(DIR+'/backups').sort().slice(0,-14))fs.unlinkSync(DIR+'/backups/'+old)}catch(e){console.error('Backup failed',e.message)}}
backup();setInterval(backup,36e5);
// a locked day can only be unlocked, never edited or removed in the same save
const locksKept=(a,b)=>(a.days||[]).filter(d=>d.locked).every(o=>{const n=b.days.find(x=>x.id===o.id);if(!n)return false;
  const{locked:l,...x}=o,{locked:m,...y}=n;return JSON.stringify(x)===JSON.stringify(y)&&(!m||JSON.stringify(m)===JSON.stringify(l))});
const locked=(u,day)=>JSON.parse(q('SELECT doc FROM users WHERE id=?',u.id).doc).days?.some(d=>d.id===day&&d.locked);
const body=req=>new Promise((ok,no)=>{const p=[];let n=0;req.on('data',d=>{n+=d.length;if(n>1e7)req.destroy();else p.push(d)});req.on('end',()=>ok(Buffer.concat(p)));req.on('error',no)});
http.createServer(async(req,res)=>{
  const send=(c,b,h={})=>{res.writeHead(c,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...h});res.end(b)};
  const json=(v,h={})=>send(200,JSON.stringify(v),{'Content-Type':'application/json',...h});
  try{
    const u=login(req.headers.authorization);
    if(!u)return send(401,'Sign in',{'WWW-Authenticate':'Basic realm="Slate Hours"'});
    const url=new URL(req.url,'http://x'),[,api,what,id]=url.pathname.split('/'),m=req.method;
    if(url.pathname==='/')return send(200,fs.readFileSync(__dirname+'/public/index.html'),{'Content-Type':'text/html; charset=utf-8'});
    if(api!=='api')return send(404);
    if(m!=='GET'&&req.headers['x-app']!=='1')return send(403);
    if(what==='data'&&m==='GET'){const r=q('SELECT version,doc FROM users WHERE id=?',u.id);return send(200,r.doc,{'Content-Type':'application/json','X-Version':r.version,'X-User':u.name})}
    if(what==='data'&&m==='PUT'){const s=(await body(req)).toString(),next=JSON.parse(s),r=q('SELECT version,doc FROM users WHERE id=?',u.id);
      if(!Array.isArray(next.days)||!Array.isArray(next.jobs))return send(400);
      if(+req.headers['x-version']!==r.version)return send(409);
      if(!locksKept(JSON.parse(r.doc),next))return send(423);
      run('INSERT INTO history(user,at,doc) VALUES(?,?,?)',u.id,new Date().toISOString(),r.doc);
      run('UPDATE users SET doc=?,version=version+1 WHERE id=?',s,u.id);return send(204,'',{'X-Version':r.version+1})}
    if(what==='history'&&m==='GET'){if(!id)return json(all('SELECT id,at FROM history WHERE user=? ORDER BY id DESC LIMIT 50',u.id));
      const r=q('SELECT doc FROM history WHERE id=? AND user=?',id,u.id);return r?json(JSON.parse(r.doc)):send(404)}
    if(what==='files'){
      if(m==='GET'&&!id)return json(all('SELECT id,day,name FROM files WHERE user=?',u.id));
      if(m==='POST'){const day=url.searchParams.get('day'),data=await body(req);if(locked(u,day))return send(423);
        run('INSERT INTO files(user,day,name,data) VALUES(?,?,?,?)',u.id,day,url.searchParams.get('name'),data);return send(204)}
      const f=q('SELECT * FROM files WHERE id=? AND user=?',id,u.id);if(!f)return send(404);
      if(m==='DELETE'){if(locked(u,f.day))return send(423);run('DELETE FROM files WHERE id=?',f.id);return send(204)}
      return send(200,f.data,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(f.name)})}
    if(what==='users'&&m==='POST'){if(u.name!=='admin')return send(403);
      const o=JSON.parse(await body(req));if(!/^[a-z0-9_-]{2,30}$/.test(o.name)||String(o.pass).length<8)return send(400);
      setUser(o.name,o.pass);return send(204)}
    send(404)
  }catch(e){console.error(e.message);if(!res.headersSent)send(400,'Request failed')}
}).listen(process.env.PORT||3000);
