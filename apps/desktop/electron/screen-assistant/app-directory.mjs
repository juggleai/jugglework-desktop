// Executables never cross this boundary. The helper issues new opaque keys on refresh.
const aliases = new Map(Object.entries({
  "com.apple.activitymonitor": ["活动监视器"],
  "com.apple.chess": ["国际象棋"], "com.apple.findmy": ["查找"], "com.apple.home": ["家庭"],
  "com.apple.photobooth": ["照片亭"], "com.apple.image_capture": ["图像捕捉"], "com.apple.news": ["新闻"],
  "com.apple.mobilephone": ["电话"], "com.apple.helpviewer": ["提示"], "com.apple.games": ["游戏"],
  "com.apple.screencontinuity": ["苹果手机镜像"], "com.apple.generativeplaygroundapp": ["图乐园"],
  "com.apple.ical": ["日历"], "com.apple.notes": ["备忘录"], "com.apple.reminders": ["提醒事项"],
  "com.apple.mail": ["邮件"], "com.apple.mobilesms": ["信息","短信"], "com.apple.maps": ["地图"],
  "com.apple.weather": ["天气"], "com.apple.photos": ["照片"], "com.apple.music": ["音乐"],
  "com.apple.preview": ["预览"], "com.apple.dictionary": ["词典","字典"], "com.apple.addressbook": ["通讯录"],
  "com.apple.podcasts": ["播客"], "com.apple.stocks": ["股市"], "com.apple.ibooksx": ["图书"],
  "com.apple.stickies": ["便笺"], "com.apple.freeform": ["无边记"], "com.apple.appstore": ["应用商店"],
  "com.apple.journal": ["手记"], "com.apple.voicememos": ["语音备忘录"],
  "com.apple.iwork.pages": ["文稿"], "com.apple.iwork.numbers": ["表格"], "com.apple.iwork.keynote": ["演讲"],
  "com.tencent.xinwechat": ["微信"], "com.bytedance.macos.feishu": ["飞书"],
  "com.tencent.meeting": ["腾讯会议"], "com.bot.pc.doubao": ["豆包"], "com.microsoft.vscode": ["VS Code"],
  "com.kingsoft.wpsoffice.mac": ["WPS"], "com.baidu.baidunetdisk-mac": ["百度网盘"],
  "ru.keepcoder.telegram": ["电报"], "com.openai.codex": ["ChatGPT"], "com.openai.chat": ["ChatGPT"],
}));
const excluded = new Set([
  "com.apple.terminal", "com.googlecode.iterm2", "com.apple.automator", "com.apple.shortcuts",
  "com.apple.passwords", "com.apple.keychainaccess", "com.apple.exposelauncher", "com.apple.backup.launcher",
]);
const reserved = /^(计算器|计算机|时钟|字体|访达|文本编辑|苹果浏览器|谷歌浏览器|safari|chrome|finder|textedit|上一个|刚才的)|终端|密码|钥匙串|快捷指令|自动操作|然后|打开|切换|启动|发送|输入|点击|删除|退出|安装|支付|转账|提交|登录|搜索|^(iterm|terminal|jugglework)/iu;
const fold = name => name.normalize("NFKC").replace(/\s+/gu,"").toLowerCase();

export function applicationDirectory(rows = []) {
  const unique = new Map();
  const candidates = new Map();
  for (const row of rows) {
    if (!/^local-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row?.key) ||
        typeof row.bundle !== "string" || !Array.isArray(row.labels)) continue;
    const id = row.bundle.toLowerCase();
    if (excluded.has(id) || /terminal|iterm|1password|keychain|passwords|bitwarden|keepass|securityagent|systempreferences/.test(id)) continue;
    const names = [...(aliases.get(id) ?? []), ...row.labels].filter(label => {
      if (typeof label !== "string" || !/^[\p{L}\p{N} ._+-]{2,48}$/u.test(label)) return false;
      const key = fold(label);
      return /^[\p{L}][\p{L}\p{N}._+-]+$/u.test(key) && !reserved.test(key);
    });
    candidates.set(row.key, names);
    for (const name of names) {
      const key = fold(name);
      if (!unique.has(key)) unique.set(key,row.key);
      else if (unique.get(key) !== row.key) unique.set(key,null);
    }
  }
  const names = new Map();
  for (const [key, labels] of candidates) {
    const label = labels.find(value => unique.get(fold(value)) === key);
    if (label) names.set(key,label);
  }
  return {
    names,
    resolve(text) {
      const match = /^(?:打开|启动|进入|切换到|切换至|切到|切回|回到|返回到|返回)(.+)$/u.exec(text);
      if (!match) return null;
      const app = unique.get(fold(match[1]));
      return app && names.has(app) ? { app, activate:true, action:"open" } : null;
    },
  };
}
