/* تشغيل: OPENAI_API_KEY=sk-... CCP_ACCOUNT=رقم_حسابك CCP_HOLDER="اسمك" BREVO_API_KEY=... node server.js   (Node 18 أو أحدث)
   الهيكل:  server.js  •  auth.js  •  ARTIO.html  •  api/ask.js   ثم افتح http://localhost:3000 */
const http=require('http'),fs=require('fs'),path=require('path');
const find=['api/ask.js','ask.js'].find(f=>fs.existsSync(path.join(__dirname,f)));
if(!find){console.error('لم أجد ask.js. ضعه في مجلد api بجانب server.js (api/ask.js).');process.exit(1);}
const ask=require('./'+find);
const auth=require('./auth');
if(find==='ask.js') console.warn('تنبيه: ask.js في المجلد الرئيسي. الأفضل نقله إلى api/ask.js (يعمل الآن كما هو).');
const PAGE=path.join(__dirname,'ARTIO.html');
if(!fs.existsSync(PAGE)){console.error('لم أجد ARTIO.html بجانب server.js.');process.exit(1);}
const localOrigin=o=>o==='null'||/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o||'');
http.createServer(async(req,res)=>{
  const url=req.url.split('?')[0];
  if(url.startsWith('/api/')){
    const o=req.headers.origin;
    if(localOrigin(o)){res.setHeader('Access-Control-Allow-Origin',o);res.setHeader('Access-Control-Allow-Headers','Content-Type,Authorization,X-Artio-Cont');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');}
    if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
    if(url==='/api/ask') return auth.gate(req,res,()=>ask(req,res));
    if(await auth.handle(req,res,url)) return;
  }
  if(req.method==='GET'&&(url==='/'||url==='/index.html'||url==='/ARTIO.html')){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return fs.createReadStream(PAGE).pipe(res);
  }
  res.writeHead(404);res.end('Not found');
}).listen(process.env.PORT||3000,()=>console.log('ARTIO: http://localhost:'+(process.env.PORT||3000)));
