import {stopPhrase} from "./mandarin.mjs";

// Local 16 kHz mono. Keep the original signal for the first pass, bound gain
// on a separate copy and keep 180 ms context on each side of the utterance.
export function speechWindow(input) {
  if (!(input instanceof Float32Array) || !input.length || input.length>320000) throw Error("invalid_audio");
  const audio=new Float32Array(input.length);
  const energy=[];
  let peak=0, prev=0, y=0;
  for (let i=0;i<input.length;i+=320) {
    let sum=0;
    for(let j=i;j<Math.min(input.length,i+320);j++) {
      const x=input[j];
      if(!Number.isFinite(x)) throw Error("invalid_audio");
      y=x-prev+.975*y;
      prev=x;
      peak=Math.max(peak,Math.abs(y));
      audio[j]=y;
      sum+=y*y;
    }
    energy.push(Math.sqrt(sum/320));
  }
  const sorted=energy.slice().sort((a,b)=>a-b);
  const floor=sorted[Math.floor(sorted.length*.12)];
  const high=sorted.at(-3)??0;
  const threshold=Math.max(.003,Math.min(.035,floor*2.1),high*.045);
  const active=e=>e>=threshold;
  const first=energy.findIndex(active), last=energy.findLastIndex(active);
  if (high<floor*1.45 || first<0 || last-first<5 || energy.filter(active).length<5) {
    audio.fill(0);
    return null;
  }
  const cut=audio.subarray(Math.max(0,(first-9)*320),(last+10)*320);
  const gain=Math.min(6,.86/Math.max(peak,.001));
  for(let i=0;i<cut.length;i++) cut[i]*=gain;
  return cut;
}

// Correct names in command positions only. Never apply fuzzy corrections
// to free input or the operands of an expression.
export function commandSpeech(text) {
  if (typeof text!=="string" || text.length>120 || /[\p{Cc}\p{Cf}]/u.test(text)) return "";
  const q=text.normalize("NFKC").replace(/\s+/gu,"").replace(/[。,!?]+$/u,"");
  if (/输入|搜索|查词|查找|查一下|搜一下|[词辞字]典查/.test(q)) return q;
  return q.replace(/^(?:嗯|呃|那个|麻烦你|麻烦|请你|请|帮我|给我)[,、]?/u,"")
    .replace(/^(?:先)?(?:帮我|给我)(?=打开|看看|算)/,"")
    .replace(/(打开|看一下|看看|看|切到|切换到|显示|进入|调出)(?:一下)?(?:秒标|妙表|秒彪|秒飙|秒表儿|秒秒表|秒表表)(?=$|[,。、]|然|再|在|顺|接|最|并)/g,"$1秒表")
    .replace(/(打开|看|切到|用)(?:活动监视气|活动监视仪|活动监事器)(?=的|内存|能耗|磁盘|网络|$)/g,"$1活动监视器")
    .replace(/(打开|看看|看|切到)(?:内纯|内存儿)(?=再|然后|顺|最|[,、]|$)/g,"$1内存")
    .replace(/([零一二三四五六七八九十两\d])[,、]?在把(?=(?:计算)?(?:结果|答案)(?:写到|写入)文本编辑)/g,"$1再把")
    .replace(/(把|将|打开)(?:仿达|访答|访达)(?=切到|切换到|设为|显示为)/g,"$1访达")
    .replace(/(?:在|再)算(?=一下|算|[零一二三四五六七八九十两\d])/g,"再算")
    .replace(/(然后|顺便|接着|最后|再)(?:呢|啊|呃|嗯|那个)[,、]?/g,"$1")
    .replace(/^(打开|看看|算一下)\1/,"$1");
}

function compareKey(q) {
  if (/输入|查|搜/.test(q)) return q;
  return q.replace(/[零一二三四五六七八九]/g,c=>String("零一二三四五六七八九".indexOf(c)))
    .replace(/[,。、]/g,"").replace(/(?:一下|帮我|请你|麻烦你|给我)/g,"")
    .replace(/(?:然后再?|接着再?|最后再?|顺便|再|在)(?=打开|看|算|计算|切到|把)/g,"再")
    .replace(/^(?:先|首先)/,"").replace(/看看(?=内存|秒表)/g,"看")
    .replace(/(?:啊|呀|呢|吧|等于多少|等于|是多少)$/,"");
}
export function chooseSpeech(first,second) {
  if (stopPhrase(first)||stopPhrase(second)) return {text:"结束对话",speechCheck:"stop"};
  const a=commandSpeech(first), b=commandSpeech(second);
  if (!a && !b) return {text:"",speechCheck:"empty"};
  if (a===b) return {text:a,speechCheck:"agreed"};
  if (/别|不|勿|停|算了|取消|撤销|错了|改成|删除|发送|支付|提交|密码|口令|验证码|退出|关掉|关闭/.test(a+b))
    return {text:"",speechCheck:"veto"};
  if (a && b && compareKey(a)===compareKey(b)) return {text:a,speechCheck:"normalized"};
  // In disagreement prefer a repeat over a guessed operand, app, or payload.
  return {text:"",speechCheck:"conflict"};
}

export async function reviewSpeech(samples,decode) {
  const prepared=speechWindow(samples);
  if (!prepared) return {text:"",speechCheck:"noise"};
  try {
    const primary=await decode(samples);
    if (stopPhrase(primary)) return {text:"结束对话",speechCheck:"stop"};
    return chooseSpeech(primary,await decode(prepared));
  } finally { new Float32Array(prepared.buffer).fill(0); }
}
