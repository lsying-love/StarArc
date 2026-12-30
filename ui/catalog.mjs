export const categories = [
  ['ai', '人工智能', 'Sparkles', '#8951d8', /人工智能|大(语言)?模型|智能体|机器学习|深度学习|机器人|神经网络|生成式|扩散模型|语音识别|图像识别|\b(ai|ml|llms?|agents?|llama|diffusion|neural|chatbot|deepseek|claude|openai|chatgpt|gpt|generative|machine.learning|deep.learning|pytorch|transformers)\b/i],
  ['dev', '开发工具', 'CodeXml', '#1676db', /开发工具|开发者|脚手架|编译器|编程语言|终端|调试|代码编辑|测试工具|命令行|开发环境|代码生成|构建工具|低代码|自动化|\b(developer|compiler|cli|ide|sdk|git|developer.tools|debugger|coding|linter|terminal|programming.language|low.code|editor|code.editor)\b/i],
  ['work', '效率办公', 'Zap', '#e07e15', /效率|生产力|文件|办公|协作|翻译|笔记|知识库|待办|日历|写作|剪贴板|桌面|工作流|邮件|时间管理|截图|日程|阅读器|远程桌面|\b(productivity|notes?|office|todo|task.manager|file.manager|workflow|collaboration|pdf|windows|sharing|markdown|translation|automation)\b/i],
  ['media', '影音图像', 'MonitorPlay', '#e14c61', /播客|视频|音[乐频]|图像|图片|漫画|媒体|动画|视觉|绘画|设计工具|录屏|播放器|游戏|截图|渲染|\b(image|audio|video|music|player|media|photos?|games?|multimedia|streaming|graphics|3d|painting)\b/i],
  ['web', '网站开发', 'PanelsTopLeft', '#039677', /前端|后端|浏览器|网站|组件库|服务端|网页|应用框架|小程序|全栈|管理系统|移动端|\b(web|frontend|front.end|backend|framework|css|html|react|vue|nextjs|javascript|webapp|android|ios|ui.library|websites?)\b/i],
  ['learn', '学习资源', 'BookOpen', '#3275dc', /教程|学习资源|入门|文档|知识点|课程|资料|书籍|学习指南|面试|历史|清单|路线图|周刊|教育|读书|手册|题库|合集|\b(awesome|books?|roadmap|course|tutorials?|learning.resources|education|examples|interviews?|documents|learn|guide|collection|resources|cheatsheet)\b/i],
  ['infra', '数据与运维', 'Database', '#2c9ba8', /服务器|数据库|数据分析|交易|股票|数据处理|数据可视化|大数据|运维|监控|容器|云原生|集群|网络|安全|基础设施|云端|代理服务|部署|存储|\b(data|database|docker|kubernetes|server|devops|network|proxy|storage|cloud|monitoring|self.hosted|security|analytics|trading)\b/i],
  ['other', '其他项目', 'Blocks', '#70798c', null]
];

export const periods = { daily: '今日', weekly: '本周', monthly: '本月', top: '总榜' };
export const keyOf = repo => repo.fullName.toLowerCase();
export function groupIds(repo) {
  const text = [repo.fullName, repo.category, repo.zh, repo.description, ...repo.topics].join(' ').replaceAll('_', '-');
  const ids = categories.filter(([, , , , re]) => re?.test(text)).map(([id]) => id);
  return ids.length ? ids : ['other'];
}
export function filterItems(items, { q = '', group = '', language = '', sort = '' } = {}) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results = items.filter(item => {
    if (language && item.language !== language) return false;
    const ids = groupIds(item);
    if (group && !ids.includes(group)) return false;
    if (!words.length) return true;
    const fields = [item.fullName, item.language, item.description, item.zh, item.category, ...(item.aliases || []),
      ...item.topics, ...categories.filter(([id]) => ids.includes(id)).map(cat => cat[1])];
    const haystack = fields.join(' ').toLowerCase();
    return words.every(word => haystack.includes(word));
  });
  if (sort === 'stars') results.sort((a, b) => b.stars - a.stars);
  if (sort === 'name') results.sort((a, b) => a.fullName.split('/')[1].localeCompare(b.fullName.split('/')[1], 'zh-Hans-CN'));
  return results;
}

export function mergeProjects(boards, picks) {
  const result = new Map();
  for (const item of [...boards.flatMap(b => b.items), ...picks]) {
    const key = keyOf(item);
    const first = result.get(key);
    result.set(key, first ? {
      ...first,
      aliases: [...new Set([...(first.aliases || []), item.zh].filter(s => s && s !== first.zh))],
      ownerId: first.ownerId || item.ownerId,
      topics: [...new Set([...first.topics, ...item.topics])],
      zh: first.zh || (first.description === item.description ? item.zh : ''),
      updatedAt: first.updatedAt || item.updatedAt,
      category: first.category || item.category,
      forks: first.forks ?? item.forks
    } : item);
  }
  return result;
}

export function shortNumber(value) {
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return String(value);
  const scale = value < 1e6 ? 1e3 : 1e6;
  return Number((value / scale).toFixed(1)) + (scale === 1e3 ? 'k' : 'M');
}
export const isWindows = name => /\.(exe|msi|msix|msixbundle|appx|appxbundle)$/i.test(name) ||
  (/(?:^|[._-])win(?:dows)?(?:32|64)?(?:[._-]|$)/i.test(name) && /\.(zip|7z|rar|tar\.gz)$/i.test(name));
export function readableSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  while (bytes >= 1024 && idx < 3) { bytes /= 1024; idx++; }
  return Number(bytes.toFixed(1)) + ' ' + units[idx];
}
