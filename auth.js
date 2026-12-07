/* ARTIO: حسابات بالإيميل + محاولات مجانية + اشتراكات (بريدي موب → CCP)
   بلا أي مكتبات خارجية. البيانات تُحفظ في data/db.json */
const fs=require('fs'),path=require('path'),crypto=require('crypto');

/* ===== الإعدادات (عدّلها هنا أو بمتغيرات البيئة) ===== */
const OWNERS=[ 'lakhnechea0@gmail.com', ...(process.env.ADMIN_EMAILS||'').split(',') ].map(s=>s.trim()).filter(Boolean);
const FREE_TRIES=10;                                   // عدد المحاولات المجانية لكل إيميل
const PLANS={ day:{price:300,days:1}, week:{price:1000,days:7}, month:{price:3500,days:30} }; // بالدينار الجزائري
const PAY_INFO={                                       // تظهر للمستخدم في لوحة الدفع
  ccp:   process.env.CCP_ACCOUNT||'',                  // رقم حساب CCP (أو RIP) الذي يستقبل المال
  holder:process.env.CCP_HOLDER ||''                   // الاسم المسجّل على الحساب
};
const MAIL_KEY=process.env.BREVO_API_KEY||'';          // لإرسال رمز الدخول بالإيميل (brevo.com، مجاني)
const MAIL_FROM=process.env.MAIL_FROM||OWNERS[0];      // يجب أن يكون مُوثَّقاً في Brevo
const DB_FILE=path.join(__dirname,'data','db.json');

/* ===== قاعدة البيانات ===== */
let db={users:{},sessions:{},otps:{},payments:[]};
try{db=Object.assign(db,JSON.parse(fs.readFileSync(DB_FILE,'utf8')));}catch(e){}
let tmr=null;
function save(){clearTimeout(tmr);tmr=setTimeout(()=>{try{fs.mkdirSync(path.dirname(DB_FILE),{recursive:true});const t=DB_FILE+'.tmp';fs.writeFileSync(t,JSON.stringify(db));fs.renameSync(t,DB_FILE);}catch(e){console.error('db save',e.message);}},150);}
process.on('exit',()=>{try{fs.mkdirSync(path.dirname(DB_FILE),{recursive:true});fs.writeFileSync(DB_FILE,JSON.stringify(db));}catch(e){}});

/* ===== أدوات ===== */
const sha=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
function norm(e){ // يمنع التحايل بالنقاط و+ في جيميل
  e=String(e||'').trim().toLowerCase();
  if(!/^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(e)||e.length>254)return null;
  let [l,d]=e.split('@'); if(d==='googlemail.com')d='gmail.com';
  if(d==='gmail.com'){l=l.split('+')[0].replace(/\./g,'');}
  return l+'@'+d;
}
const OWNER_SET=new Set(OWNERS.map(norm).filter(Boolean));
const isOwner=e=>OWNER_SET.has(e);
const now=()=>Date.now();
function send(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
function body(req,max=20000){return new Promise((ok,no)=>{let b='',n=0;req.on('data',c=>{n+=c.length;if(n>max){no(new Error('big'));req.destroy();}else b+=c;});req.on('end',()=>{try{ok(JSON.parse(b||'{}'));}catch(e){ok({});}});req.on('error',no);});}
const hits={};
function limited(key,max,ms){const t=now();const a=(hits[key]=(hits[key]||[]).filter(x=>t-x<ms));if(a.length>=max)return true;a.push(t);return false;}
const ip=req=>(process.env.TRUST_PROXY?String(req.headers['x-forwarded-for']||'').split(',')[0].trim():'')||req.socket.remoteAddress||'?';
function userOf(req){
  const m=/^Bearer (\w{20,})$/.exec(req.headers.authorization||''); if(!m)return null;
  const s=db.sessions[sha(m[1])]; if(!s||s.exp<now())return null;
  const u=db.users[s.email]; if(!u)return null;
  return {email:s.email,u,hash:sha(m[1])};
}
const subActive=u=>!!(u.subUntil&&u.subUntil>now());
const unlimited=(email,u)=>isOwner(email)||subActive(u);
function view(x){
  const {email,u}=x;
  return {email,owner:isOwner(email),unlimited:unlimited(email,u),sub_until:subActive(u)?u.subUntil:null,
    tries_left:Math.max(0,FREE_TRIES-(u.used||0)),tries_total:FREE_TRIES,
    pending:db.payments.filter(p=>p.email===email&&p.status==='pending').map(p=>({id:p.id,plan:p.plan,at:p.at}))};
}
async function mail(to,subject,text){
  if(!MAIL_KEY){console.log(`\n[بريد غير مُفعّل] إلى ${to}\n${subject}\n${text}\n`);return true;}
  try{const r=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':MAIL_KEY,'content-type':'application/json'},
    body:JSON.stringify({sender:{name:'ARTIO',email:MAIL_FROM},to:[{email:to}],subject,textContent:text})});
    if(!r.ok)console.error('mail',r.status,await r.text());return r.ok;}catch(e){console.error('mail',e.message);return false;}
}
function addDays(u,days){const base=subActive(u)?u.subUntil:now();u.subUntil=base+days*86400000;}

/* ===== حارس /api/ask: يحسب المحاولات على الخادم ===== */
function gate(req,res,next){
  const x=userOf(req);
  if(!x)return send(res,401,{error:'سجّل الدخول بالإيميل أولاً.',need:'login'});
  const {email,u}=x;
  if(unlimited(email,u))return next();
  const cont=req.headers['x-artio-cont']==='1';
  // إكمال جواب انقطع: لا يُحسب محاولة جديدة (بحدّ أقصى وخلال 10 دقائق من السؤال)
  if(cont&&u.lastAsk&&now()-u.lastAsk<600000&&(u.conts||0)<8){u.conts=(u.conts||0)+1;return next();}
  if((u.used||0)>=FREE_TRIES)return send(res,402,{error:'انتهت محاولاتك المجانية. اشترك للمتابعة.',need:'pay'});
  u.used=(u.used||0)+1;u.lastAsk=now();u.conts=0;save();
  res.on('finish',()=>{if(res.statusCode>=400&&u.used>0){u.used--;save();}}); // فشل الطلب = لا تُحسب
  next();
}

/* ===== المسارات ===== */
async function handle(req,res,url){
  if(!url.startsWith('/api/')||url==='/api/ask')return false;
  const route=url.slice(5);
  try{
    if(req.method==='GET'&&route==='config'){send(res,200,{plans:PLANS,ccp:PAY_INFO.ccp,holder:PAY_INFO.holder,free:FREE_TRIES});return true;}
    if(req.method==='GET'&&route==='me'){const x=userOf(req);if(!x){send(res,401,{error:'غير مسجّل'});return true;}send(res,200,view(x));return true;}
    if(req.method!=='POST'&&route!=='admin/pending'){send(res,405,{error:'method'});return true;}
    const b=req.method==='POST'?await body(req):{};

    if(route==='login'){
      const e=norm(b.email); if(!e){send(res,400,{error:'الإيميل غير صالح.'});return true;}
      if(limited('ip:'+ip(req),20,3600000)||limited('em:'+e,5,3600000)){send(res,429,{error:'محاولات كثيرة، جرّب لاحقاً.'});return true;}
      const old=db.otps[e]; if(old&&now()-old.at<45000){send(res,429,{error:'انتظر قليلاً قبل طلب رمز جديد.'});return true;}
      const code=String(crypto.randomInt(0,1000000)).padStart(6,'0');
      db.otps[e]={h:sha(e+code),at:now(),exp:now()+600000,tries:0};save();
      const ok=await mail(b.email.trim(),'رمز الدخول إلى ARTIO','رمز الدخول: '+code+'\nصالح 10 دقائق. إن لم تطلبه فتجاهل الرسالة.');
      send(res,ok?200:502,ok?{ok:true}:{error:'تعذّر إرسال الرمز، حاول لاحقاً.'});return true;
    }
    if(route==='verify'){
      const e=norm(b.email),o=e&&db.otps[e];
      if(!o||o.exp<now()){send(res,400,{error:'الرمز منتهٍ، اطلب رمزاً جديداً.'});return true;}
      if(++o.tries>5){delete db.otps[e];save();send(res,429,{error:'أخطأت كثيراً، اطلب رمزاً جديداً.'});return true;}
      const h=sha(e+String(b.code||'').trim());
      if(!crypto.timingSafeEqual(Buffer.from(h),Buffer.from(o.h))){save();send(res,400,{error:'الرمز غير صحيح.'});return true;}
      delete db.otps[e];
      db.users[e]=db.users[e]||{used:0,created:now()};
      const tok=crypto.randomBytes(32).toString('hex');
      db.sessions[sha(tok)]={email:e,exp:now()+60*86400000};
      for(const k in db.sessions)if(db.sessions[k].exp<now())delete db.sessions[k];
      save();send(res,200,Object.assign({token:tok},view({email:e,u:db.users[e]})));return true;
    }
    const x=userOf(req); if(!x){send(res,401,{error:'سجّل الدخول أولاً.'});return true;}
    if(route==='logout'){delete db.sessions[x.hash];save();send(res,200,{ok:true});return true;}

    if(route==='pay'){ // المستخدم يعلن أنه دفع؛ المشرف يتحقق من وصول المال في CCP ثم يفعّل
      const plan=b.plan,ref=String(b.ref||'').trim().slice(0,60),name=String(b.name||'').trim().slice(0,80);
      if(!PLANS[plan]||ref.length<4){send(res,400,{error:'اختر الاشتراك وأدخل رقم عملية الدفع (4 خانات على الأقل).'});return true;}
      if(db.payments.filter(p=>p.email===x.email&&p.status==='pending').length>=3){send(res,429,{error:'لديك طلبات قيد المراجعة بالفعل.'});return true;}
      if(db.payments.some(p=>p.ref===ref&&p.status!=='rejected')){send(res,400,{error:'رقم العملية هذا مسجّل من قبل.'});return true;}
      const p={id:crypto.randomBytes(6).toString('hex'),email:x.email,plan,ref,name,at:now(),status:'pending'};
      db.payments.push(p);save();
      mail(OWNERS[0],'طلب اشتراك جديد في ARTIO',`${x.email}\nالخطة: ${plan} (${PLANS[plan].price} دج)\nرقم العملية: ${ref}\nالاسم: ${name}\nتحقق من وصول المبلغ إلى CCP ثم فعّله من لوحة المشرف.`);
      send(res,200,{ok:true});return true;
    }

    if(route.startsWith('admin/')){
      if(!isOwner(x.email)){send(res,403,{error:'للمشرف فقط.'});return true;}
      if(route==='admin/pending'){send(res,200,{list:db.payments.filter(p=>p.status==='pending').map(p=>Object.assign({price:PLANS[p.plan].price},p))});return true;}
      if(route==='admin/approve'||route==='admin/reject'){
        const p=db.payments.find(q=>q.id===b.id&&q.status==='pending'); if(!p){send(res,404,{error:'الطلب غير موجود.'});return true;}
        if(route==='admin/approve'){const u=db.users[p.email]=db.users[p.email]||{used:0,created:now()};addDays(u,PLANS[p.plan].days);p.status='approved';}
        else p.status='rejected';
        p.done=now();save();send(res,200,{ok:true});return true;
      }
      if(route==='admin/grant'){
        const e=norm(b.email);if(!e||!PLANS[b.plan]){send(res,400,{error:'بيانات ناقصة.'});return true;}
        const u=db.users[e]=db.users[e]||{used:0,created:now()};addDays(u,PLANS[b.plan].days);save();send(res,200,{ok:true,until:u.subUntil});return true;
      }
    }
    send(res,404,{error:'not found'});return true;
  }catch(e){send(res,e.message==='big'?413:500,{error:'خطأ في الخادم'});return true;}
}
if(!PAY_INFO.ccp)console.warn('تنبيه: رقم CCP غير مضبوط. شغّل بـ CCP_ACCOUNT=... CCP_HOLDER="..." ليظهر للمشتركين.');
if(!MAIL_KEY)console.warn('تنبيه: BREVO_API_KEY غير مضبوط، رموز الدخول ستُطبع في الطرفية فقط (لا تصل للمستخدمين).');
module.exports={handle,gate};
