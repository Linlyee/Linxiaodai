import type { ComponentType } from 'react';
import {
  BatteryCharging,
  Compass,
  Flame,
  Headphones,
  Salad,
  Soup,
  Sparkles,
  UsersRound,
  Zap,
} from 'lucide-react';
import type { ExtractedRequirements, MealMood, SavedMealOccasion, TasteTag } from '../types';

export const spiceLabel: Record<string, string> = {
  none: '不辣',
  mild: '微辣',
  medium: '中辣',
  hot: '重辣',
};

export const statusLabel: Record<string, string> = {
  pending_payment: '待支付',
  paid: '待商家接单',
  accepted: '商家已接单',
  preparing: '商家制作中',
  ready_for_pickup: '待骑手取餐',
  picked_up: '骑手已取餐',
  delivering: '配送中',
  completed: '已完成',
  cancelled: '已取消',
};

export const savedOccasionLabels: Record<SavedMealOccasion, string> = {
  anytime: '随时想吃',
  workday: '加班救星',
  reward: '奖励自己',
  together: '朋友聚餐',
  light: '清爽回血',
};

export const moodLabels: Record<MealMood, string> = {
  delighted: '被惊艳',
  comforted: '很治愈',
  satisfied: '稳稳满足',
  not_for_me: '继续寻找',
};

export const tagLabels: Record<TasteTag, string> = {
  flavorful: '够味',
  just_right: '刚刚好',
  fresh: '清爽',
  generous: '分量足',
  fast: '送得快',
  surprising: '有惊喜',
  reorder: '会复购',
};

export type AppetiteAnswer =
  | 'recharge'
  | 'reward'
  | 'explore'
  | 'solo'
  | 'together'
  | 'fast'
  | 'spicy'
  | 'comfort'
  | 'fresh';

export interface AppetiteProfile {
  key: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
  name: string;
  tagline: string;
  note: string;
  accentColor: string;
  requirements: ExtractedRequirements;
}

export const appetiteQuestions: Array<{
  eyebrow: string;
  title: string;
  options: Array<{
    value: AppetiteAnswer;
    icon: ComponentType<{ size?: number; strokeWidth?: number }>;
    label: string;
    hint: string;
  }>;
}> = [
  {
    eyebrow: '01 · 此刻状态',
    title: '这一餐，想给自己什么？',
    options: [
      { value: 'recharge', icon: BatteryCharging, label: '原地回血', hint: '需要一份踏实的能量' },
      { value: 'reward', icon: Sparkles, label: '认真犒赏', hint: '今天值得吃点好的' },
      { value: 'explore', icon: Compass, label: '味觉出逃', hint: '想尝试一点新鲜感' },
    ],
  },
  {
    eyebrow: '02 · 用餐场景',
    title: '今天的饭桌是什么气氛？',
    options: [
      { value: 'solo', icon: Headphones, label: '自在独处', hint: '一个人也要好好吃饭' },
      { value: 'together', icon: UsersRound, label: '一起热闹', hint: '适合分享才最开心' },
      { value: 'fast', icon: Zap, label: '速战速决', hint: '快一点，也别将就' },
    ],
  },
  {
    eyebrow: '03 · 味觉直觉',
    title: '不要思考，第一口想要？',
    options: [
      { value: 'spicy', icon: Flame, label: '热烈上头', hint: '香辣过瘾，越吃越来劲' },
      { value: 'comfort', icon: Soup, label: '温暖满足', hint: '熟悉的味道最能治愈' },
      { value: 'fresh', icon: Salad, label: '清爽轻盈', hint: '吃完舒服，没有负担' },
    ],
  },
];

export function formatMoney(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function formatConversationTime(value: string) {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return `今天 ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return `昨天 ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
  }
  return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

export function getMealMoment(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 10) {
    return { label: '早餐灵感', meal: '早餐', headline: '给今天一个不匆忙的开始', note: '清醒一点，也要吃得踏实' };
  }
  if (hour >= 10 && hour < 15) {
    return { label: '午餐灵感', meal: '午餐', headline: '忙归忙，午饭不能随便', note: '用一顿刚好的饭，把电量补回来' };
  }
  if (hour >= 15 && hour < 18) {
    return { label: '午后灵感', meal: '下午加餐', headline: '留一点甜和松弛给下午', note: '不必很重，也别让快乐缺席' };
  }
  if (hour >= 18 && hour < 22) {
    return { label: '晚餐灵感', meal: '晚餐', headline: '把今天收进一顿热乎的饭里', note: '好好吃饭，是一天温柔的收尾' };
  }
  return { label: '夜宵灵感', meal: '夜宵', headline: '夜还没结束，胃口也值得被照顾', note: '选一份满足，但不必太有负担' };
}

export function summaryText(requirements: ExtractedRequirements) {
  const parts: string[] = [];
  if (requirements.peopleCount) parts.push(`${requirements.peopleCount} 人`);
  if (requirements.budget) {
    parts.push(`${requirements.budgetScope === 'delivered' ? '到手价' : '商品价'} ¥${requirements.budget.max} 以内`);
  }
  if (requirements.spiceLevel) parts.push(spiceLabel[requirements.spiceLevel]);
  if (requirements.cuisines?.length) parts.push(requirements.cuisines.join('、'));
  return parts.length ? `继续补充需求：${parts.join(' / ')}` : '';
}

export function buildRecoveryOptions(requirements: ExtractedRequirements) {
  const options: Array<{ label: string; detail: string; prompt: string }> = [];
  if (requirements.budget) {
    const relaxedBudget = Math.ceil((requirements.budget.max + 10) / 5) * 5;
    const scope = requirements.budgetScope === 'delivered' ? '到手价' : '商品价';
    options.push({
      label: `放宽到 ¥${relaxedBudget}`,
      detail: `${scope}预算增加一点`,
      prompt: `${scope} ${relaxedBudget} 元以内，其他条件不变`,
    });
    if (requirements.budgetScope === 'delivered') {
      options.push({
        label: '配送费另算',
        detail: `商品仍控制在 ¥${requirements.budget.max} 内`,
        prompt: `按商品价控制在 ${requirements.budget.max} 元以内，配送费另算，其他条件不变`,
      });
    }
  }
  if (requirements.cuisines?.length) {
    options.push({ label: '不限菜系', detail: '保留预算和口味', prompt: '菜系不限，其他条件不变' });
  }
  if (requirements.spiceLevel && options.length < 3) {
    options.push({ label: '口味不限', detail: '扩大可选商品范围', prompt: '口味不限，其他条件不变' });
  }
  if (!options.length) {
    options.push({ label: '看看热销', detail: '30 元商品价内', prompt: '推荐 30 元以内销量最好的商品' });
  }
  return options.slice(0, 3);
}

export function buildComposerSuggestions(value: string, requirements: ExtractedRequirements) {
  const query = value.trim();
  const library = [
    { text: '20 元以内销量最好的午餐', hint: '商品价 · 销量优先' },
    { text: '到手价 30 元以内，30 分钟内送到', hint: '含配送费 · 速度优先' },
    { text: '来点清淡的，不要海鲜', hint: '口味与忌口' },
    { text: '想吃日料，评分最高的优先', hint: '菜系 · 评分优先' },
  ];
  if (!query) {
    if (requirements.budget) {
      const budget = requirements.budget.max;
      return [
        { text: `到手价 ${budget} 元以内，其他条件不变`, hint: '将配送费计入预算' },
        { text: '30 分钟内送到，其他条件不变', hint: '增加配送时限' },
        { text: '销量最好的优先，其他条件不变', hint: '调整排序方式' },
      ];
    }
    return library.slice(0, 3);
  }
  const directMatches = library.filter(
    item =>
      item.text.includes(query) ||
      [...query].filter(character => character.trim()).every(character => item.text.includes(character)),
  );
  if (directMatches.length) return directMatches.slice(0, 3);
  const contextual: Array<{ text: string; hint: string }> = [];
  if (!/(销量|评分|最快|性价比|实惠)/.test(query)) {
    contextual.push({ text: `${query}，销量最好的优先`, hint: '补充销量排序' });
  }
  if (!/(元|块|预算|到手价|商品价)/.test(query)) {
    contextual.push({ text: `${query}，到手价 30 元以内`, hint: '补充含配送预算' });
  }
  if (!/(分钟|送到|配送|尽快)/.test(query)) {
    contextual.push({ text: `${query}，30 分钟内送到`, hint: '补充配送时限' });
  }
  if (contextual.length < 3 && !/(清淡|辣|口味)/.test(query)) {
    contextual.push({ text: `${query}，口味清淡一些`, hint: '补充口味偏好' });
  }
  if (contextual.length < 3) {
    contextual.push({ text: `${query}，评分最高的优先`, hint: '补充评分排序' });
  }
  return contextual.slice(0, 3);
}

export function buildAppetiteProfile(answers: AppetiteAnswer[], base: ExtractedRequirements): AppetiteProfile {
  const [energy, scene, taste] = answers;
  const common = {
    ...base,
    peopleCount: scene === 'together' ? Math.max(base.peopleCount || 0, 2) : base.peopleCount,
  };
  if (taste === 'spicy') {
    return {
      key: 'fire',
      icon: Flame,
      name: '人间烟火充电站',
      tagline: '今天的快乐，要热烈到冒泡。',
      note:
        energy === 'reward'
          ? '你不是在随便吃饭，是在认真奖励今天没有放弃的自己。'
          : '需要一点麻辣鲜香，把电量和好心情一起拉满。',
      accentColor: '#EA580C',
      requirements: {
        ...common,
        spiceLevel: 'hot',
        cuisines: ['川菜', '韩餐'],
        deliveryTimeLimit: scene === 'fast' ? 25 : base.deliveryTimeLimit,
      },
    };
  }
  if (taste === 'fresh') {
    return {
      key: 'breeze',
      icon: Salad,
      name: '清醒绿洲漫游者',
      tagline: '轻一点，身体会先说谢谢。',
      note:
        energy === 'explore'
          ? '你想要新鲜，也懂得给味蕾留一点呼吸感。'
          : '你追求的不是少吃，而是吃完依然轻盈自在。',
      accentColor: '#0D9488',
      requirements: {
        ...common,
        spiceLevel: 'none',
        cuisines: ['轻食', '日料'],
        deliveryTimeLimit: scene === 'fast' ? 25 : 35,
      },
    };
  }
  if (scene === 'together') {
    return {
      key: 'party',
      icon: UsersRound,
      name: '快乐共享召集人',
      tagline: '好吃的事，要和喜欢的人平分。',
      note: '比起精致的一人份，你更在意满桌选择和筷子碰在一起的热闹。',
      accentColor: '#D97706',
      requirements: { ...common, cuisines: ['中餐', '韩餐'], spiceLevel: base.spiceLevel || 'mild' },
    };
  }
  if (scene === 'fast') {
    return {
      key: 'swift',
      icon: Zap,
      name: '高效能量补给官',
      tagline: '时间很赶，味道不能敷衍。',
      note: '你清楚自己要什么：迅速、可靠、吃完能继续漂亮地解决问题。',
      accentColor: '#0F766E',
      requirements: {
        ...common,
        cuisines: ['快餐', '面食'],
        deliveryTimeLimit: 25,
        spiceLevel: base.spiceLevel || 'mild',
      },
    };
  }
  if (energy === 'explore') {
    return {
      key: 'voyager',
      icon: Compass,
      name: '味觉边界探险家',
      tagline: '今天不吃熟悉答案。',
      note: '重复会让你失去胃口，一点陌生、一点惊喜，才配得上今天这一餐。',
      accentColor: '#BE123C',
      requirements: { ...common, cuisines: ['日料', '韩餐'], spiceLevel: base.spiceLevel || 'mild' },
    };
  }
  return {
    key: 'comfort',
    icon: Soup,
    name: '碳水拥抱收藏家',
    tagline: '世界很吵，饭要温暖。',
    note:
      energy === 'reward'
        ? '你值得一份无需解释的满足感，让熟悉的香气稳稳接住今天。'
        : '比起猎奇，你更想被一口热乎的味道温柔接住。',
    accentColor: '#EA580C',
    requirements: { ...common, cuisines: ['中餐', '面食'], spiceLevel: base.spiceLevel || 'mild' },
  };
}
