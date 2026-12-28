const publishedRuleFiles = {
  "private-domain": "local/private-domain.list",
  "private-ip": "local/private-ip.list",
  "tencent-messaging": "direct/tencent-messaging.list",
  "netease-music": "direct/netease-music.list",
  "china-ip-lookup": "direct/china-ip-lookup.list",
  "china-exceptions": "direct/china-exceptions.list",
  "china-domains": "direct/china-domains.list",
  "apple-download": "apple/download.list",
  "apple-system": "apple/system.list",
  "apple-services": "apple/services.list",
  "apple-icloud": "apple/icloud.list",
  "apple-media": "apple/media.list",
  "apple-intelligence": "apple/intelligence.list",
  captcha: "verification/captcha.list",
  "ai-openai": "ai/openai.list",
  "ai-anthropic": "ai/anthropic.list",
  "ai-anthropic-ip": "ai/anthropic-ip.list",
  "ai-xai": "ai/xai.list",
  "ai-google": "ai/google.list",
  "ai-coding": "ai/coding.list",
  "ai-general": "ai/general.list",
  steam: "gaming/steam.list",
  "steam-download": "gaming/steam-download.list",
  "steam-online": "gaming/steam-online.list",
  epic: "gaming/epic.list",
  discord: "messaging/discord.list",
  developer: "developer/developer.list",
  media: "media/media.list",
  bilibili: "media/bilibili.list",
  anigamer: "media/anigamer.list",
  telegram: "social/telegram.list",
  x: "social/x.list",
  reddit: "social/reddit.list",
  instagram: "social/instagram.list",
  facebook: "social/facebook.list",
  linkedin: "social/linkedin.list",
  tiktok: "social/tiktok.list",
} as const;

export const mihomoRuleProviders = Object.fromEntries(
  Object.entries(publishedRuleFiles).map(([name, file]) => [
    name,
    {
      type: "http",
      behavior: "classical",
      format: "text",
      url: `https://rules.flacier.com/rules/${file}`,
      path: `./ruleset/personal/${name}.list`,
      interval: 86_400,
    },
  ]),
);

// Mihomo matches classical providers rule by rule; its copy of the large domestic list uses the domain behavior instead.
export const mihomoProfileRuleProviders = {
  ...mihomoRuleProviders,
  "china-domains": {
    type: "http",
    behavior: "domain",
    format: "text",
    url: "https://rules.flacier.com/rules/mihomo/china-domains.txt",
    path: "./ruleset/personal/china-domains.domain.txt",
    interval: 86_400,
  },
};

export const metadataFilter = "(?i)(剩余|流量|到期|过期|官网|客服|订阅|Expire|Traffic)";
export const mihomoPolicyDisplayNames: Record<string, string> = {
  GLOBAL: "GLOBAL", AUTO: "♻️ 自动选择", AI: "🤖 AI", CLAUDE: "🧠 Claude", CAPTCHA: "🧩 人机验证", APPLE: "🍎 Apple",
  ICLOUD: "☁️ iCloud", "APPLE-MEDIA": "🎧 Apple 媒体", "APPLE-INTELLIGENCE": "✨ Apple 智能",
  "APPLE-DOWNLOAD": "📥 Apple 下载", "APPLE-SYSTEM": "⚙️ Apple 系统",
  STEAM: "🎮 Steam", "STEAM-DOWNLOAD": "📥 Steam 下载", "STEAM-ONLINE": "🕹️ Steam 联机", EPIC: "🎮 Epic",
  DISCORD: "💬 Discord", DEV: "🛠️ 开发服务", MEDIA: "🎬 流媒体", BILIBILI: "📺 哔哩哔哩",
  ANIGAMER: "📺 巴哈姆特", DEFAULT: "🐟 未匹配流量",
  TELEGRAM: "✈️ Telegram", X: "💬 X", REDDIT: "🗨️ Reddit", INSTAGRAM: "📷 Instagram",
  FACEBOOK: "👥 Facebook", LINKEDIN: "💼 LinkedIn", TIKTOK: "🎵 TikTok",
};

// Other groups carry an emoji in their names; GLOBAL must keep Mihomo's reserved name, so only it keeps its icon.
export function displayMihomoGroup(group: { name: string; proxies?: readonly string[]; icon?: string }) {
  const { icon, ...rest } = group;
  return {
    ...rest,
    name: mihomoPolicyDisplayNames[group.name] ?? group.name,
    ...(group.proxies ? { proxies: group.proxies.map(name => mihomoPolicyDisplayNames[name] ?? name) } : {}),
    ...(group.name === "GLOBAL" && icon ? { icon } : {}),
  };
}

export function displayMihomoRule(rule: string): string {
  const parts = rule.split(",");
  const index = parts.at(-1) === "no-resolve" ? parts.length - 2 : parts.length - 1;
  parts[index] = mihomoPolicyDisplayNames[parts[index]] ?? parts[index];
  return parts.join(",");
}
const policyIconBase = "https://rules.flacier.com/policy-icons";
export const countryGroupNames: Record<string, string> = {
  US: "🇺🇸 美国", JP: "🇯🇵 日本", SG: "🇸🇬 新加坡", HK: "🇭🇰 香港",
  TW: "🇨🇳 台湾", KR: "🇰🇷 韩国", EU: "🇪🇺 欧洲",
};

// A code may be followed by the node's number (HK01). GB after a number is a data quota.
export const countryNodeFilters = {
  US: "🇺🇸|美国|美國|United States|Los Angeles|Seattle|San Jose|New York|Dallas|Chicago|(^|[ _-])(US|USA)([ _\\d-]|$)",
  JP: "🇯🇵|日本|Japan|Tokyo|Osaka|(^|[ _-])JP([ _\\d-]|$)",
  SG: "🇸🇬|新加坡|Singapore|(^|[ _-])SG([ _\\d-]|$)",
  HK: "🇭🇰|香港|Hong Kong|(^|[ _-])HK([ _\\d-]|$)",
  TW: "🇹🇼|台湾|台灣|Taiwan|Taipei|(^|[ _-])TW([ _\\d-]|$)",
  KR: "🇰🇷|韩国|韓國|South Korea|Seoul|(^|[ _-])KR([ _\\d-]|$)",
  GB: "🇬🇧|英国|英國|United Kingdom|London|(?:^[ _-]?|\\D[ _-])(?:UK|GB)(?:[ _\\d-]|$)",
  DE: "🇩🇪|德国|德國|Germany|Frankfurt|(?:^|[ _-])DE(?:[ _\\d-]|$)",
  FR: "🇫🇷|法国|法國|France|Paris|(?:^|[ _-])FR(?:[ _\\d-]|$)",
  NL: "🇳🇱|荷兰|荷蘭|Netherlands|Amsterdam|(?:^|[ _-])NL(?:[ _\\d-]|$)",
  IT: "🇮🇹|意大利|Italy|(?:^|[ _-])IT(?:[ _\\d-]|$)",
  ES: "🇪🇸|西班牙|Spain|(?:^|[ _-])ES(?:[ _\\d-]|$)",
  CH: "🇨🇭|瑞士|Switzerland|(?:^|[ _-])CH(?:[ _\\d-]|$)",
  CA: "🇨🇦|加拿大|Canada|Toronto|Vancouver|(?:^|[ _-])CA(?:[ _\\d-]|$)",
  AU: "🇦🇺|澳大利亚|澳大利亞|Australia|Sydney|Melbourne|(?:^|[ _-])AU(?:[ _\\d-]|$)",
  RU: "🇷🇺|俄罗斯|俄羅斯|Russia|Moscow|(?:^|[ _-])RU(?:[ _\\d-]|$)",
  IN: "🇮🇳|印度|India|Mumbai|(?:^|[ _-])IN(?:[ _\\d-]|$)",
  BR: "🇧🇷|巴西|Brazil|São Paulo|Sao Paulo|(?:^|[ _-])BR(?:[ _\\d-]|$)",
  VN: "🇻🇳|越南|Vietnam|(?:^|[ _-])VN(?:[ _\\d-]|$)",
  TH: "🇹🇭|泰国|泰國|Thailand|Bangkok|(?:^|[ _-])TH(?:[ _\\d-]|$)",
  MY: "🇲🇾|马来西亚|馬來西亞|Malaysia|Kuala Lumpur|(?:^|[ _-])MY(?:[ _\\d-]|$)",
  ID: "🇮🇩|印度尼西亚|印度尼西亞|Indonesia|Jakarta|(?:^|[ _-])ID(?:[ _\\d-]|$)",
  PH: "🇵🇭|菲律宾|菲律賓|Philippines|Manila|(?:^|[ _-])PH(?:[ _\\d-]|$)",
} as const;

export const countryFlagRules = [
  { flag: "🇺🇸", filter: countryNodeFilters.US },
  { flag: "🇯🇵", filter: countryNodeFilters.JP },
  { flag: "🇸🇬", filter: countryNodeFilters.SG },
  { flag: "🇭🇰", filter: countryNodeFilters.HK },
  { flag: "🇨🇳", filter: countryNodeFilters.TW },
  { flag: "🇰🇷", filter: countryNodeFilters.KR },
  { flag: "🇬🇧", filter: countryNodeFilters.GB },
  { flag: "🇩🇪", filter: countryNodeFilters.DE },
  { flag: "🇫🇷", filter: countryNodeFilters.FR },
  { flag: "🇳🇱", filter: countryNodeFilters.NL },
  { flag: "🇮🇹", filter: countryNodeFilters.IT },
  { flag: "🇪🇸", filter: countryNodeFilters.ES },
  { flag: "🇨🇭", filter: countryNodeFilters.CH },
  { flag: "🇨🇦", filter: countryNodeFilters.CA },
  { flag: "🇦🇺", filter: countryNodeFilters.AU },
  { flag: "🇷🇺", filter: countryNodeFilters.RU },
  { flag: "🇮🇳", filter: countryNodeFilters.IN },
  { flag: "🇧🇷", filter: countryNodeFilters.BR },
  { flag: "🇻🇳", filter: countryNodeFilters.VN },
  { flag: "🇹🇭", filter: countryNodeFilters.TH },
  { flag: "🇲🇾", filter: countryNodeFilters.MY },
  { flag: "🇮🇩", filter: countryNodeFilters.ID },
  { flag: "🇵🇭", filter: countryNodeFilters.PH },
] as const;

function countryGroup(name: string, filter: string) {
  return {
    name,
    type: "select",
    "include-all": true,
    "exclude-type": "direct",
    filter,
    "exclude-filter": metadataFilter,
    icon: `${policyIconBase}/region.svg`,
  };
}

export const FIXED_IP_GROUP = "🇺🇸 美国固定 IP";

export const businessProxyGroupNames = [
  "AI", "CLAUDE", "CAPTCHA", "APPLE", "ICLOUD", "APPLE-MEDIA", "APPLE-INTELLIGENCE", "APPLE-DOWNLOAD", "APPLE-SYSTEM",
  "STEAM", "STEAM-DOWNLOAD", "STEAM-ONLINE", "EPIC", "DISCORD",
  "DEV", "MEDIA", "BILIBILI", "ANIGAMER", "TELEGRAM", "X", "REDDIT", "INSTAGRAM",
  "FACEBOOK", "LINKEDIN", "TIKTOK", "DEFAULT",
] as const;

function businessGroup(name: typeof businessProxyGroupNames[number], icon: string, initial = "GLOBAL") {
  return {
    name,
    type: "select",
    proxies: [...new Set([initial, "GLOBAL", "AUTO", FIXED_IP_GROUP, ...Object.keys(countryGroupNames), "DIRECT"])],
    "include-all": true,
    "exclude-filter": metadataFilter,
    icon: `${policyIconBase}/${icon}.svg`,
  };
}

export const mihomoProxyGroups = [
  {
    name: "GLOBAL",
    type: "select",
    proxies: ["AUTO", FIXED_IP_GROUP, "US", "JP", "SG", "HK", "TW", "KR", "EU", "DIRECT"],
    "include-all": true,
    "exclude-filter": metadataFilter,
    icon: `${policyIconBase}/globe.svg`,
  },
  {
    name: "AUTO",
    type: "url-test",
    "include-all": true,
    "exclude-type": "direct",
    url: "https://cp.cloudflare.com/generate_204",
    interval: 300,
    tolerance: 80,
    "exclude-filter": metadataFilter,
    icon: `${policyIconBase}/auto.svg`,
  },
  // 固定 IP 出口：收自建节点，空组时 Mihomo 用 REJECT 兜底。
  // 这里不绑定任何供应商：服务端生成配置时会用订阅里实际的自建节点覆盖成员，
  // 没有自建节点的订阅则整组省略（见 withSelfHostedExit）。覆写文件里保持全量候选，由使用者自行收窄。
  {
    name: FIXED_IP_GROUP,
    type: "select",
    "include-all": true,
    "exclude-filter": metadataFilter,
    "empty-fallback": "REJECT" as const,
    icon: `${policyIconBase}/region.svg`,
  },
  countryGroup(
    "US",
    `(?i)(${countryNodeFilters.US})`,
  ),
  countryGroup(
    "JP",
    `(?i)(${countryNodeFilters.JP})`,
  ),
  countryGroup(
    "SG",
    `(?i)(${countryNodeFilters.SG})`,
  ),
  countryGroup(
    "HK",
    `(?i)(${countryNodeFilters.HK})`,
  ),
  countryGroup(
    "TW",
    `(?i)(${countryNodeFilters.TW})`,
  ),
  countryGroup(
    "KR",
    `(?i)(${countryNodeFilters.KR})`,
  ),
  countryGroup(
    "EU",
    "(?i)(🇬🇧|🇩🇪|🇫🇷|🇳🇱|🇮🇹|🇪🇸|🇨🇭|🇪🇺|英国|英國|United Kingdom|London|德国|德國|Germany|Frankfurt|法国|法國|France|Paris|荷兰|荷蘭|Netherlands|Amsterdam|意大利|Italy|西班牙|Spain|瑞士|Switzerland|(^[ _-]?|\\D[ _-])(UK|GB|DE|FR|NL|IT|ES|CH|EU)([ _\\d-]|$))",
  ),
  businessGroup("AI", "ai"),
  businessGroup("CLAUDE", "ai", "AI"),
  businessGroup("CAPTCHA", "route", "CLAUDE"),
  businessGroup("APPLE", "apple"),
  businessGroup("ICLOUD", "apple"),
  businessGroup("APPLE-MEDIA", "play"),
  businessGroup("APPLE-INTELLIGENCE", "ai"),
  businessGroup("APPLE-DOWNLOAD", "download", "DIRECT"),
  businessGroup("APPLE-SYSTEM", "apple", "DIRECT"),
  businessGroup("STEAM", "steam"),
  businessGroup("STEAM-DOWNLOAD", "download"),
  businessGroup("STEAM-ONLINE", "game"),
  businessGroup("EPIC", "game"),
  businessGroup("DISCORD", "chat"),
  businessGroup("DEV", "code"),
  businessGroup("MEDIA", "play"),
  businessGroup("BILIBILI", "play", "DIRECT"),
  businessGroup("ANIGAMER", "play", "TW"),
  businessGroup("TELEGRAM", "chat"),
  businessGroup("X", "chat"),
  businessGroup("REDDIT", "chat"),
  businessGroup("INSTAGRAM", "chat"),
  businessGroup("FACEBOOK", "chat"),
  businessGroup("LINKEDIN", "chat"),
  businessGroup("TIKTOK", "play"),
  businessGroup("DEFAULT", "route"),
].map(group => ({
  ...group,
  name: countryGroupNames[group.name] ?? group.name,
  ...("proxies" in group && group.proxies ? { proxies: group.proxies.map(name => countryGroupNames[name] ?? name) } : {}),
  "empty-fallback": "REJECT" as const,
}));

export const mihomoRules = [
  "DOMAIN-SUFFIX,todesk.com,DIRECT",
  "DOMAIN-SUFFIX,todesk.cn,DIRECT",
  "DOMAIN-SUFFIX,alipay.com,DIRECT",
  "DOMAIN-SUFFIX,alipayobjects.com,DIRECT",
  "DOMAIN-SUFFIX,alicdn.com,DIRECT",
  "DOMAIN-SUFFIX,jinhefilm.com,DIRECT",
  // ICBC online banking: its domains and two online banking server ranges go direct before any other rule.
  "DOMAIN-SUFFIX,icbc.com.cn,DIRECT",
  "DOMAIN-SUFFIX,icbc.com,DIRECT",
  "DOMAIN-SUFFIX,95588.com,DIRECT",
  "IP-CIDR,117.131.49.0/24,DIRECT,no-resolve",
  "IP-CIDR,120.204.111.0/24,DIRECT,no-resolve",
  "RULE-SET,private-domain,DIRECT",
  "RULE-SET,private-ip,DIRECT,no-resolve",
  "RULE-SET,tencent-messaging,DIRECT",
  "RULE-SET,netease-music,DIRECT",
  // Classical lists match in order: the download hosts sit inside the store and iCloud suffixes.
  "RULE-SET,apple-download,APPLE-DOWNLOAD",
  "RULE-SET,apple-system,APPLE-SYSTEM",
  "RULE-SET,apple-services,APPLE",
  "RULE-SET,apple-icloud,ICLOUD",
  "RULE-SET,apple-media,APPLE-MEDIA",
  "RULE-SET,apple-intelligence,APPLE-INTELLIGENCE",
  // Domestic domains go direct before the AI process rules. The two groups below overlap the
  // domestic list or its exceptions and keep their own selectable policy ahead of them.
  "RULE-SET,steam-download,STEAM-DOWNLOAD",
  "RULE-SET,bilibili,BILIBILI",
  // Domestic IP lookups would show a page the home address, so they leave through the default proxy.
  "RULE-SET,china-ip-lookup,DEFAULT",
  "RULE-SET,china-exceptions,DEFAULT",
  "RULE-SET,china-domains,DIRECT",
  "PROCESS-NAME-REGEX,(?i)^claude(\\.exe)?$,CLAUDE",
  // The Claude list also holds these hosts; its processes are matched above, so this covers browsers and other apps.
  "RULE-SET,captcha,CAPTCHA",
  "RULE-SET,ai-anthropic,CLAUDE",
  "PROCESS-NAME-REGEX,(?i)^codex(\\.exe)?$,AI",
  "RULE-SET,ai-openai,AI",
  "RULE-SET,ai-xai,AI",
  "RULE-SET,ai-google,AI",
  "RULE-SET,ai-coding,AI",
  "RULE-SET,ai-general,AI",
  "RULE-SET,steam-online,STEAM-ONLINE",
  "RULE-SET,steam,STEAM",
  "RULE-SET,epic,EPIC",
  "RULE-SET,discord,DISCORD",
  "RULE-SET,developer,DEV",
  "RULE-SET,anigamer,ANIGAMER",
  "RULE-SET,media,MEDIA",
  "RULE-SET,telegram,TELEGRAM",
  "RULE-SET,x,X",
  "RULE-SET,reddit,REDDIT",
  "RULE-SET,instagram,INSTAGRAM",
  "RULE-SET,facebook,FACEBOOK",
  "RULE-SET,linkedin,LINKEDIN",
  "RULE-SET,tiktok,TIKTOK",
  "RULE-SET,ai-anthropic-ip,CLAUDE,no-resolve",
  "GEOIP,CN,DIRECT",
  "MATCH,DEFAULT",
] as const;

// Mihomo skips a matched rule when the selected exit cannot carry UDP and, with nothing left, sends the packet DIRECT
// from the home address. Only such UDP reaches rules after MATCH: it goes through the automatic proxy group instead,
// and is refused only when that group's pick cannot carry UDP either, so it never falls back to DIRECT.
export const mihomoUdpFallbackRules = [
  "NETWORK,UDP,AUTO",
  "NETWORK,UDP,REJECT",
] as const;

// AI and Claude keep one exit: each of their rule sets is followed by a refusal of the UDP its selected exit cannot carry.
// Without it Mihomo keeps matching and a later rule, MATCH included, would send QUIC out of a second address; with it
// QUIC falls back to TCP on the service's own exit. The exceptions to the domestic list need the same refusal, since the
// next rule that matches them is the domestic list itself.
const aiUdpRefusal = (rule: string) => {
  if (!/^RULE-SET,(?:[^,]+,(?:AI|CLAUDE|CAPTCHA)|china-(?:ip-lookup|exceptions),DEFAULT)(?:,|$)/u.test(rule)) return [];
  const [, set, , flag] = rule.split(",");
  return [`AND,((NETWORK,UDP),(RULE-SET,${set}${flag === "no-resolve" ? ",no-resolve" : ""})),REJECT`];
};
// Match the desktop network helper and CLI before domestic services, after LAN exceptions.
const claudeProcesses = "PROCESS-NAME-REGEX,^Claude Helper|^[Cc]laude$|^[Cc]laude\\.exe$";
const claudeUdpRefusal = `AND,((NETWORK,UDP),(${claudeProcesses})),REJECT`;
export const mihomoAiUdpRefusals = [claudeUdpRefusal, ...mihomoRules.flatMap(aiUdpRefusal)];

// WebRTC learns its public address from STUN servers, and a domestic one would be reached through the domestic list or
// GEOIP,CN and answer with the home address. Browser STUN leaves through DEFAULT, the exit web pages use, so WebRTC and
// HTTP show one address; when that exit cannot carry UDP the STUN is refused rather than sent out of a second exit.
// The Claude app keeps one exit, so its STUN is refused outright. The patterns avoid parentheses inside AND rules.
const stunPorts = "3478/5349/19302-19309";
export const browserProcessPatterns = [
  "^firefox$", "^firefox\\.exe$", "^plugin-container$", "^plugin-container\\.exe$",
  "^Google Chrome Helper", "^chrome\\.exe$", "^Microsoft Edge Helper", "^msedge\\.exe$",
  "^Brave Browser Helper", "^brave\\.exe$", "^com\\.apple\\.WebKit\\.",
];
const browserStun = `(NETWORK,UDP),(DST-PORT,${stunPorts}),(PROCESS-NAME-REGEX,${browserProcessPatterns.join("|")})`;
export const mihomoStunRules = [
  `AND,(${browserStun}),DEFAULT`,
  `AND,(${browserStun}),REJECT`,
  `AND,((NETWORK,UDP),(DST-PORT,${stunPorts}),(PROCESS-NAME-REGEX,^Claude Helper)),REJECT`,
];

// Exact executable names from the installed macOS apps, including their network helpers.
// These cover IP-only connections without sending an entire shared cloud range directly.
export const mihomoProfileRules = [
  "PROCESS-NAME,ToDesk,DIRECT",
  "PROCESS-NAME,ToDesk_Service,DIRECT",
  "PROCESS-NAME,ToDesk_Session,DIRECT",
  "PROCESS-NAME,ToDesk_Session_Proxy,DIRECT",
  "PROCESS-NAME,ToDesk_Screenwall_Helper,DIRECT",
  "PROCESS-NAME,ToDesk_XPCHelper,DIRECT",
  "PROCESS-NAME,ToDesk.exe,DIRECT",
  "PROCESS-NAME,ToDesk_Service.exe,DIRECT",
  "PROCESS-NAME,WeChat,DIRECT",
  "PROCESS-NAME,WeChatAppEx,DIRECT",
  "PROCESS-NAME,WeChatAppEx Helper,DIRECT",
  "PROCESS-NAME,QQ,DIRECT",
  "PROCESS-NAME,QQ Helper,DIRECT",
  "PROCESS-NAME,NeteaseMusic,DIRECT",
  "PROCESS-NAME,NeteaseMusic Helper,DIRECT",
  ...mihomoStunRules,
  ...mihomoRules.flatMap(rule => rule === "RULE-SET,private-ip,DIRECT,no-resolve"
    ? [rule, `${claudeProcesses},CLAUDE`, claudeUdpRefusal]
    : [rule, ...aiUdpRefusal(rule)]),
  ...mihomoUdpFallbackRules,
] as const;
