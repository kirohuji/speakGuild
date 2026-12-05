/**
 * Replace 中文翻译题集 (80 topics) with daily-life grammar-focused zh→en set.
 * Keeps topic IDs / sortOrder; strips numbered title prefixes.
 *
 * Usage: node scripts/replace-zh-translation-pack.mjs
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const env = readFileSync(resolve(__dirname, '../.env'), 'utf8');
for (const line of env.split('\n')) {
  const m = line.match(/^DATABASE_URL=(.*)$/);
  if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, '');
}

const SCENE_ID = 'cmvhb8u6a0002sba46d9zr13e';

const GROUPS = [
  '定语从句与关系词',
  '状语从句与逻辑连接',
  '名词性从句',
  '非谓语动词',
  '被动语态与客观表达',
  '比较结构与程度表达',
  '虚拟语气与假设',
  '倒装、强调与独立主格',
];

/** @type {Array<{title:string,focus:string,source:string,reference:string,tips:string[]}>} */
const ITEMS = [
  // —— 1–10 定语从句 ——
  {
    title: '半夜叫的狗',
    focus: '限制性定语从句 + 被动',
    source: '我邻居家那只总在半夜叫的狗，昨天终于被送走了。',
    reference:
      'The dog that always barked in the middle of the night at my neighbour’s place was finally taken away yesterday.',
    tips: [
      '用 that/which 引导限制性定语从句修饰 dog。',
      '“被送走”用被动：was taken away / was rehomed。',
    ],
  },
  {
    title: '偏僻却好吃的面馆',
    focus: '非限制性定语从句 + 让步',
    source: '她推荐的那家小面馆，虽然位置偏僻，味道却出奇地好。',
    reference:
      'The little noodle shop she recommended, which is rather out of the way, tastes surprisingly good.',
    tips: [
      'she recommended 作定语；which 引导非限制性定语从句补充位置信息。',
      'although / while 可表达让步，也可用 which 从句内嵌 although。',
    ],
  },
  {
    title: '营业到凌晨的便利店',
    focus: '定语从句 + 时间状语',
    source: '我们住的小区附近，最近开了一家营业到凌晨的便利店。',
    reference:
      'Near the neighbourhood where we live, a convenience store that stays open until the early hours has recently opened.',
    tips: [
      'where we live 修饰 neighbourhood。',
      'that stays open until... 修饰 convenience store。',
    ],
  },
  {
    title: '地铁上的陌生人',
    focus: '限制性定语从句',
    source: '这就是那个在地铁上帮我找回钱包的陌生人。',
    reference:
      'This is the stranger who helped me get my wallet back on the subway.',
    tips: ['who 引导定语从句修饰 stranger；help sb (to) do 是常用搭配。'],
  },
  {
    title: '能坐一下午的咖啡馆',
    focus: '定语从句 + 比较隐含',
    source: '我更喜欢那些能让人安静坐一下午的咖啡馆。',
    reference:
      'I prefer cafés where you can sit quietly for a whole afternoon.',
    tips: [
      'where / in which 引导定语从句描述场所。',
      'prefer A (to B) 隐含比较，不必逐词译“更”。',
    ],
  },
  {
    title: '闹钟设成周末模式',
    focus: 'the reason why + 表语从句',
    source: '他迟到的原因是他把闹钟设成了周末模式。',
    reference:
      'The reason why he was late is that he had set his alarm to weekend mode.',
    tips: [
      'the reason why... is that... 是固定结构。',
      '也可用 The reason he was late is that...（省略 why）。',
    ],
  },
  {
    title: '公共场合外放视频',
    focus: 'any...that + 定语从句',
    source: '任何在公共场合大声外放视频的人，都会让周围的人很不舒服。',
    reference:
      'Anyone who plays videos out loud in public makes the people around them uncomfortable.',
    tips: [
      'Anyone who... / Any person that... 表“任何……的人”。',
      'play out loud / blast videos 比逐词“外放”更自然。',
    ],
  },
  {
    title: '打动人的普通故事',
    focus: '定语从句 + 强调结构',
    source: '这本书最打动我的地方，是它讲了一个我们每个人都经历过的普通故事。',
    reference:
      'What strikes me most about this book is that it tells an ordinary story that almost everyone has lived through.',
    tips: [
      'What... is that... 用主语从句/强调结构突出“最打动人的地方”。',
      'that almost everyone has lived through 修饰 story。',
    ],
  },
  {
    title: '愿意主动道歉的人',
    focus: 'those who + 比较级',
    source: '那些愿意主动道歉的人，往往更容易修复关系。',
    reference:
      'Those who are willing to apologise first often find it easier to mend a relationship.',
    tips: [
      'Those who... 是高频定语结构。',
      'find it easier to... 表达“更容易……”。',
    ],
  },
  {
    title: '上周去过的火锅店',
    focus: '非限制性定语从句 + 时间状语',
    source: '我们约在了上周去过的那家火锅店，届时我会提前到。',
    reference:
      'We’ve arranged to meet at the hotpot restaurant we went to last week, where I’ll arrive a little early.',
    tips: [
      'we went to last week 作定语；where 可作非限制性补充。',
      '届时 → then / when we meet / on the day。',
    ],
  },
  // —— 11–20 状语从句 ——
  {
    title: '雨中赶到机场',
    focus: '让步状语从句',
    source: '尽管下着大雨，我们还是按时赶到了机场。',
    reference:
      'Although it was raining heavily, we still made it to the airport on time.',
    tips: ['Although / Even though + 从句；主句可用 still 加强转折。'],
  },
  {
    title: '提前说一声带早餐',
    focus: '条件状语从句',
    source: '只要你提前告诉我一声，我就可以帮你带一份早餐。',
    reference:
      'As long as you let me know in advance, I can bring you breakfast.',
    tips: ['As long as / If only you... 表条件；in advance = 提前。'],
  },
  {
    title: '天热夜散步的人多了',
    focus: 'as 引导时间/原因 + 比较级',
    source: '随着天气越来越热，小区里晚上散步的人也多了起来。',
    reference:
      'As the weather gets hotter, more people in the neighbourhood go for evening walks.',
    tips: ['As... 表“随着”；more people... 对应“多了起来”。'],
  },
  {
    title: '除非亲自去一趟',
    focus: 'unless + 条件句',
    source: '除非你亲自去一趟，否则很难说清楚这件事。',
    reference:
      'Unless you go there yourself, it’s hard to explain the matter clearly.',
    tips: ['Unless = if... not；后面通常接肯定形式。'],
  },
  {
    title: '排队再长也解释清楚',
    focus: 'no matter how + 让步',
    source: '无论排队的人有多少，她都坚持把每个顾客的问题解释清楚。',
    reference:
      'No matter how long the queue is, she insists on explaining every customer’s question clearly.',
    tips: [
      'No matter how + adj/adv + 主谓；也可用 However long...。',
      'insist on doing 表坚持做某事。',
    ],
  },
  {
    title: '手机没电路问找店',
    focus: '原因状语从句 + 并列',
    source: '由于手机没电了，我只好一路问路才找到那家店。',
    reference:
      'Because my phone had run out of battery, I had to ask for directions all the way before I finally found the shop.',
    tips: [
      'run out of battery / die 表没电。',
      'had to... before... 串联“只好……才……”。',
    ],
  },
  {
    title: '习惯早起状态不同',
    focus: 'once + 条件状语从句',
    source: '一旦你习惯了早起，整个人的状态都会不一样。',
    reference:
      'Once you get used to getting up early, you’ll feel completely different.',
    tips: ['Once + 从句；get used to + doing 表习惯。'],
  },
  {
    title: '没拿到名次也学到很多',
    focus: 'even if + 让步',
    source: '即使最后没有拿到名次，这次比赛也让我学到了很多。',
    reference:
      'Even if I didn’t place in the end, I still learned a lot from this competition.',
    tips: ['Even if / Even though；place = 拿到名次。'],
  },
  {
    title: '提前标记路线',
    focus: '目的状语从句 + 被动',
    source: '为了避免再次走错路，他提前在手机上标记好了路线。',
    reference:
      'To avoid getting lost again, he marked the route on his phone in advance.',
    tips: [
      'To / In order to + 动词原形表目的。',
      '也可 so that he wouldn’t get lost again。',
    ],
  },
  {
    title: '妈觉得我穿得太少',
    focus: 'however + 让步状语从句',
    source: '无论你怎么解释，我妈还是觉得我穿得太少。',
    reference:
      'However you explain it, my mum still thinks I’m not wearing enough.',
    tips: [
      'However + 主谓 = No matter how you...。',
      'not wearing enough / underdressed 更自然。',
    ],
  },
  // —— 21–30 名词性从句 ——
  {
    title: '要不要带孩子旅行',
    focus: '表语从句 + whether',
    source: '现在的问题是，我们到底要不要带孩子一起去旅行。',
    reference:
      'The question now is whether we should take the kids with us on the trip.',
    tips: ['表语从句用 whether（正式语境少用 if）；should 表商量语气。'],
  },
  {
    title: '为何突然改变主意',
    focus: '主语从句 + it 形式主语',
    source: '目前还不清楚他为什么突然改变了主意。',
    reference: 'It is still unclear why he suddenly changed his mind.',
    tips: ['It is unclear why...；why 引导主语从句实际内容。'],
  },
  {
    title: '说的话和对不上',
    focus: '主语从句 + 定语',
    source: '他昨天说的那番话，和后来发生的事情完全对不上。',
    reference:
      'What he said yesterday doesn’t match what happened afterwards at all.',
    tips: ['What he said / What happened 均为名词性从句作主语/宾语。'],
  },
  {
    title: '排队两小时买奶茶',
    focus: '宾语从句 + 不定式',
    source: '我一直不明白为什么有人愿意花两个小时排队买一杯奶茶。',
    reference:
      'I’ve never understood why anyone would be willing to queue for two hours just to buy a cup of milk tea.',
    tips: [
      'why 引导宾语从句；be willing to + 不定式。',
      'just to buy... 表目的。',
    ],
  },
  {
    title: '熬夜影响情绪记忆',
    focus: '宾语从句 + 副词修饰',
    source: '研究发现，长期熬夜会明显影响人的情绪和记忆力。',
    reference:
      'Research has found that staying up late for a long time can significantly affect people’s mood and memory.',
    tips: [
      'that 引导宾语从句；significantly / markedly 对应“明显”。',
    ],
  },
  {
    title: '谁来组织同学聚会',
    focus: '主语从句 + whoever',
    source: '不管谁来组织这次同学聚会，都得先统计一下人数。',
    reference:
      'Whoever organises this class reunion will have to count the headcount first.',
    tips: ['Whoever = anyone who，作主语；have to 表“得”。'],
  },
  {
    title: '他们还记得生日',
    focus: '主语从句 + 强调',
    source: '真正让我感动的是，他们还记得我的生日。',
    reference: 'What really moved me was that they still remembered my birthday.',
    tips: ['What really moved me was that... 强调结构。'],
  },
  {
    title: '孩子适应新学校',
    focus: '表语从句 + whether',
    source: '她担心的是，孩子能不能适应新学校的环境。',
    reference:
      'What worries her is whether the child can adapt to the new school environment.',
    tips: ['What worries her is whether...；adapt to = 适应。'],
  },
  {
    title: '周末去哪而不是出不出',
    focus: '宾语从句 + 并列',
    source: '我们可以商量的是周末去哪里玩，而不是要不要出去玩。',
    reference:
      'What we can discuss is where to go this weekend, not whether to go out at all.',
    tips: [
      'where to go / whether to... 是疑问词+不定式名词短语。',
      'not... 对比“而不是”。',
    ],
  },
  {
    title: '低估每天散步的好处',
    focus: '表语从句 + 比较',
    source: '事实是，大多数人都低估了每天坚持散步的长期好处。',
    reference:
      'The fact is that most people underestimate the long-term benefits of sticking to a daily walk.',
    tips: [
      'The fact is that...；underestimate 对应“低估”。',
      'stick to / keep up 表坚持。',
    ],
  },
  // —— 31–40 非谓语 ——
  {
    title: '躲进路边书店',
    focus: '现在分词作状语',
    source: '面对突然下起的大雨，我们只好躲进路边的一家书店。',
    reference:
      'Faced with a sudden downpour, we had to duck into a bookstore by the roadside.',
    tips: [
      'Faced with... / Facing... 分词作状语。',
      'duck into / shelter in 比 hide 更自然。',
    ],
  },
  {
    title: '朋友推荐的早餐店',
    focus: '过去分词作定语 + 被动',
    source: '被朋友推荐的那家早餐店，每天早上都排着长队。',
    reference:
      'The breakfast place recommended by a friend has a long queue every morning.',
    tips: ['recommended by... 过去分词短语作后置定语。'],
  },
  {
    title: '五点半赶头班地铁',
    focus: '不定式作目的状语',
    source: '为了赶上第一班地铁，他每天五点半就起床。',
    reference:
      'To catch the first subway train, he gets up at half past five every day.',
    tips: ['To catch... 表目的；也可用 in order to。'],
  },
  {
    title: '旅行就是想放松',
    focus: '不定式作表语',
    source: '我这次旅行的目的，就是想彻底放松几天。',
    reference:
      'The purpose of this trip is to completely unwind for a few days.',
    tips: ['be to do 不定式作表语；unwind / switch off = 放松。'],
  },
  {
    title: '考虑到明天上班就散了',
    focus: '现在分词作状语 + 否定',
    source: '考虑到第二天还要上班，大家十点不到就散了。',
    reference:
      'Considering that we all had to work the next day, everyone left before ten.',
    tips: [
      'Considering that... 分词作状语。',
      'before ten / not yet ten 对应“十点不到”。',
    ],
  },
  {
    title: '承认忘了约定时间',
    focus: '动名词作宾语 + 定语从句',
    source: '他承认自己忘记了我们约好的时间。',
    reference:
      'He admitted forgetting the time we had agreed on.',
    tips: [
      'admit doing / admit to doing；we had agreed on 修饰 time。',
    ],
  },
  {
    title: '自己做饭更划算',
    focus: '过去分词作状语 + 比较',
    source: '和外卖相比，自己做饭在健康和花费上都更划算。',
    reference:
      'Compared with ordering takeaway, cooking at home is better for both health and cost.',
    tips: [
      'Compared with/to... 过去分词作状语。',
      'better for A and B / more worthwhile in terms of...。',
    ],
  },
  {
    title: '自动清洗扫地机器人',
    focus: '不定式作定语 + 被动',
    source: '我打算下个月买一台能自动清洗的扫地机器人。',
    reference:
      'I’m planning to buy a robot vacuum that can clean itself automatically next month.',
    tips: [
      'plan to do；that can clean itself / with a self-cleaning function。',
      '不定式也可用 a vacuum to clean itself，但定语从句更清晰。',
    ],
  },
  {
    title: '反复商量改到周末',
    focus: '完成式分词作状语',
    source: '经过反复商量，我们最终决定把聚会改到周末。',
    reference:
      'Having discussed it repeatedly, we finally decided to move the gathering to the weekend.',
    tips: ['Having done... 完成式分词表“在……之后”。'],
  },
  {
    title: '戴耳机练琴不打扰',
    focus: '不定式否定式 + 目的',
    source: '为了避免打扰邻居，他晚上练琴时总是戴着耳机。',
    reference:
      'To avoid disturbing the neighbours, he always wears headphones when he practises the piano at night.',
    tips: [
      'To avoid doing...；否定目的也可用 so as not to disturb...。',
    ],
  },
  // —— 41–50 被动 ——
  {
    title: '快递柜塞满了',
    focus: '现在完成被动',
    source: '我们楼下的快递柜已经被塞得满满当当了。',
    reference:
      'The parcel lockers downstairs have already been stuffed full.',
    tips: ['have been + 过去分词；stuffed / packed 表塞满。'],
  },
  {
    title: '据说周末要排两小时',
    focus: 'it is said that + 被动',
    source: '据说这家店周末要排两个小时的队。',
    reference:
      'It is said that you have to queue for two hours at this shop on weekends.',
    tips: [
      'It is said that...；也可 This shop is said to have a two-hour queue...。',
    ],
  },
  {
    title: '借书月底前必须还',
    focus: '情态动词被动',
    source: '所有借出去的书都必须在月底之前还回图书馆。',
    reference:
      'All borrowed books must be returned to the library by the end of the month.',
    tips: ['must be returned；by the end of the month = 月底之前。'],
  },
  {
    title: '刚开业就不达标',
    focus: '被动 + 时间状语',
    source: '那家餐厅刚开业就被发现卫生不达标。',
    reference:
      'The restaurant was found not to meet hygiene standards soon after it opened.',
    tips: [
      'was found to...；soon after it opened 对应“刚开业就”。',
    ],
  },
  {
    title: '早睡早起对身体好',
    focus: 'it is widely believed that',
    source: '大家都认为，早睡早起对身体有好处。',
    reference:
      'It is widely believed that going to bed early and getting up early is good for your health.',
    tips: ['It is widely believed that... 客观表达“大家都认为”。'],
  },
  {
    title: '照片该好好保存',
    focus: '被动 + 原因状语',
    source: '这些照片应该被好好保存，因为它们记录了很多回忆。',
    reference:
      'These photos should be carefully kept, because they hold so many memories.',
    tips: ['should be kept / preserved；because 引导原因。'],
  },
  {
    title: '新地铁线预计开通',
    focus: '被动 + 将来',
    source: '新的地铁线路预计明年年底正式开通。',
    reference:
      'The new subway line is expected to open officially by the end of next year.',
    tips: ['is expected to...；by the end of next year。'],
  },
  {
    title: '会上反复提起没答案',
    focus: '被动 + 转折',
    source: '会上这个问题被反复提起，却始终没人给出答案。',
    reference:
      'This issue was raised repeatedly at the meeting, yet no one ever gave an answer.',
    tips: ['was raised；yet / but 表转折。'],
  },
  {
    title: '超市因价格欺诈被罚',
    focus: '被动 + 原因',
    source: '据报道，那家超市因为价格欺诈被罚了款。',
    reference:
      'It was reported that the supermarket was fined for price fraud.',
    tips: [
      'It was reported that...；was fined for...。',
    ],
  },
  {
    title: '老手艺面临失传',
    focus: '被动 + 并列',
    source: '这些老手艺正面临失传的危险，需要更多人关注。',
    reference:
      'These traditional crafts are at risk of being lost and need more people to pay attention to them.',
    tips: [
      'are at risk of being lost；and 并列“需要关注”。',
      '也可 These crafts are facing the danger of dying out...。',
    ],
  },
  // —— 51–60 比较 ——
  {
    title: '今年电费涨了近一半',
    focus: '比较结构 + 百分比',
    source: '和去年相比，今年夏天的电费涨了将近一半。',
    reference:
      'Compared with last year, this summer’s electricity bill has risen by nearly half.',
    tips: ['Compared with...；rise by nearly half / increase by almost 50%。'],
  },
  {
    title: '远比想象麻烦',
    focus: 'much more...than',
    source: '这件事远比我想象的要麻烦得多。',
    reference: 'This matter is far more troublesome than I had imagined.',
    tips: ['far / much / a lot more... than... 加强比较。'],
  },
  {
    title: '越早准备越不慌',
    focus: 'the more...the more',
    source: '越早开始准备，考试前就越不容易慌。',
    reference:
      'The earlier you start preparing, the less likely you are to panic before the exam.',
    tips: ['The + 比较级..., the + 比较级...；the less likely...。'],
  },
  {
    title: '东西差不多价格差一截',
    focus: '让步 + 对比',
    source: '虽然两家店卖的东西差不多，价格却差了一大截。',
    reference:
      'Although the two shops sell almost the same things, their prices differ by a wide margin.',
    tips: [
      'Although...；differ a lot / there is a big gap in price。',
    ],
  },
  {
    title: '游泳最适合我',
    focus: '最高级 + 比较',
    source: '在所有我试过的健身方式里，游泳最适合我。',
    reference:
      'Of all the workouts I’ve tried, swimming suits me best.',
    tips: ['Of all...；suits me best / is the best fit for me。'],
  },
  {
    title: '工资不是唯一标准',
    focus: 'not the only + 比较隐含',
    source: '工资高低并不是选择工作的唯一标准。',
    reference:
      'How much you earn is not the only criterion for choosing a job.',
    tips: ['not the only...；criterion / factor / consideration。'],
  },
  {
    title: '新家方便大于搬家辛苦',
    focus: 'far more...than',
    source: '搬进新家带来的方便，远大于搬家那几天的辛苦。',
    reference:
      'The convenience of moving into a new home far outweighs the hardship of those few moving days.',
    tips: ['far outweigh / is far greater than...。'],
  },
  {
    title: '练习越多球技越稳',
    focus: 'the more...the more + 进行时',
    source: '随着练习次数越来越多，他打羽毛球的技术也越来越稳。',
    reference:
      'The more he practises, the more steady his badminton skills are becoming.',
    tips: ['The more..., the more...；进行时强调“越来越”。'],
  },
  {
    title: '打电话比微信说得清',
    focus: 'compared with + 比较',
    source: '和发微信相比，打电话在表达清楚事情上更有效。',
    reference:
      'Compared with sending WeChat messages, calling is more effective for making things clear.',
    tips: ['Compared with A, B is more effective for...。'],
  },
  {
    title: '花费可能超预算',
    focus: '比较级 + 被动/推测',
    source: '这次旅行的花费可能比我们预算的还要高一些。',
    reference:
      'The cost of this trip may be a bit higher than what we budgeted for.',
    tips: ['may be higher than...；what we budgeted for 作比较对象。'],
  },
  // —— 61–70 虚拟 ——
  {
    title: '早点出门就不会误车',
    focus: '虚拟过去 + 否定',
    source: '如果当初早点出门，我们就不会错过那班火车了。',
    reference:
      'If we had left earlier, we wouldn’t have missed that train.',
    tips: ['If + had done, would have done 表对过去的虚拟。'],
  },
  {
    title: '没你帮忙搬不动',
    focus: '虚拟条件 + 否定',
    source: '要是没有你帮忙，我一个人肯定搬不动这些家具。',
    reference:
      'If it hadn’t been for your help, I definitely couldn’t have moved this furniture on my own.',
    tips: [
      'If it hadn’t been for... / Without your help...。',
      'couldn’t have done 表过去不可能。',
    ],
  },
  {
    title: '建议先查天气预报',
    focus: 'suggest that + 虚拟',
    source: '我建议你出发前先查一下天气预报。',
    reference:
      'I suggest that you check the weather forecast before you set off.',
    tips: [
      'suggest that sb (should) do；美式常省略 should。',
    ],
  },
  {
    title: '多陪家人少盯手机',
    focus: 'should + 建议',
    source: '我们应该多花点时间陪家人，而不是总盯着手机。',
    reference:
      'We should spend more time with family instead of always staring at our phones.',
    tips: ['should + 原形；instead of doing 表“而不是”。'],
  },
  {
    title: '明天不下雨就野餐',
    focus: '真实条件 + 将来',
    source: '假如明天不下雨，我们就去公园野餐。',
    reference:
      'If it doesn’t rain tomorrow, we’ll go for a picnic in the park.',
    tips: ['真实条件：If + 现在时，will + 原形。'],
  },
  {
    title: '如果我是你会先商量',
    focus: '虚拟现在',
    source: '如果我是你，我会先把这件事跟家里人商量一下。',
    reference:
      'If I were you, I would talk it over with my family first.',
    tips: ['If I were you（正式用 were）；would + 原形。'],
  },
  {
    title: '宁愿昨天没答应搬家',
    focus: 'would rather + 虚拟过去',
    source: '他宁愿昨天没有答应帮朋友搬家。',
    reference:
      'He would rather he hadn’t agreed to help his friend move yesterday.',
    tips: ['would rather + 过去完成时表对过去的后悔。'],
  },
  {
    title: '邻居提醒才没忘关煤气',
    focus: 'but for + 虚拟',
    source: '要不是邻居提醒，我们差点就忘了关煤气。',
    reference:
      'But for the neighbour’s reminder, we would nearly have forgotten to turn off the gas.',
    tips: [
      'But for... = If it hadn’t been for...。',
      'would have forgotten；turn off the gas。',
    ],
  },
  {
    title: '搬走前必须打扫干净',
    focus: 'require that + 虚拟被动',
    source: '房东要求所有租客在搬走前必须把房间打扫干净。',
    reference:
      'The landlord requires that all tenants (should) clean the room thoroughly before moving out.',
    tips: [
      'require that sb (should) do；也可 be cleaned（被动）。',
    ],
  },
  {
    title: '时间不是问题想去哪',
    focus: '假设 + 让步',
    source: '假设时间完全不是问题，你最想去哪里旅行？',
    reference:
      'Assuming that time were no issue at all, where would you most like to travel?',
    tips: [
      'Assuming that...；were 表假设；would like to。',
    ],
  },
  // —— 71–80 倒装强调 ——
  {
    title: '亲自去过才明白多美',
    focus: 'only + 倒装',
    source: '只有亲自去过一次，你才会明白那个小镇有多美。',
    reference:
      'Only after you have been there yourself will you understand how beautiful that small town is.',
    tips: [
      'Only after... + 助动词 + 主语 + 动词（部分倒装）。',
    ],
  },
  {
    title: '不起眼小店里的牛肉面',
    focus: '强调句',
    source: '正是在那家不起眼的小店里，我吃到了最好吃的牛肉面。',
    reference:
      'It was in that unremarkable little shop that I had the best beef noodles I’ve ever tasted.',
    tips: ['It was... that... 强调地点状语。'],
  },
  {
    title: '刚坐下电话就响',
    focus: 'hardly...when + 倒装',
    source: '他刚坐下准备吃饭，电话就响了。',
    reference:
      'Hardly had he sat down to eat when the phone rang.',
    tips: [
      'Hardly had sb done... when...；也可用 No sooner... than...。',
    ],
  },
  {
    title: '天气再糟快递也送到',
    focus: 'no matter how + 倒装/让步',
    source: '无论天气多么糟糕，快递员都会按时把包裹送到。',
    reference:
      'No matter how bad the weather is, the courier will deliver the parcel on time.',
    tips: [
      'No matter how + adj；主句不倒装。',
      '若用 Never will the courier fail... 才是倒装强调。',
    ],
  },
  {
    title: '小习惯决定生活质量',
    focus: '强调句 + 定语',
    source: '正是这些每天的小习惯，最终决定了我们的生活质量。',
    reference:
      'It is these small daily habits that ultimately determine our quality of life.',
    tips: ['It is... that...；that 后接定语强调对象。'],
  },
  {
    title: '晚饭后各自回房',
    focus: '独立主格/分词状语',
    source: '晚饭吃完后，大家各自回房间休息了。',
    reference:
      'Dinner finished, everyone went back to their rooms to rest.',
    tips: [
      'Dinner finished 独立主格；也可用 After dinner was finished...。',
    ],
  },
  {
    title: '房租水电都涨了',
    focus: 'not only + 倒装',
    source: '不仅房租涨了，水电费也跟着涨了不少。',
    reference:
      'Not only has the rent gone up, but the utility bills have also risen a lot.',
    tips: [
      'Not only + 助动词 + 主语... but (also)...。',
    ],
  },
  {
    title: '搬了次家才知道东西多',
    focus: 'not until + 倒装',
    source: '直到亲自搬了一次家，我才知道东西有多少。',
    reference:
      'Not until I had moved house myself did I realise how much stuff I owned.',
    tips: [
      'Not until... + 助动词 + 主语 + 动词。',
    ],
  },
  {
    title: '天气允许就去烧烤',
    focus: '独立主格/省略条件',
    source: '天气允许的话，我们周末就去郊外烧烤。',
    reference:
      'Weather permitting, we’ll go for a barbecue in the countryside this weekend.',
    tips: ['Weather permitting 独立主格 = If the weather permits。'],
  },
  {
    title: '缺少沟通才为小事吵',
    focus: '强调句 + 原因',
    source: '正是因为平时缺少沟通，他们才会为一点小事吵起来。',
    reference:
      'It is precisely because they usually lack communication that they end up arguing over trivial things.',
    tips: [
      'It is because... that...；precisely 加强语气。',
      'end up doing / argue over trivial things。',
    ],
  },
];

function buildConfig(item, groupName) {
  const tipLines = item.tips.map((t) => `- ${t}`).join('\n');
  return {
    writing: {
      genre: 'translation',
      scope: 'sentence',
      maxWords: 300,
      minWords: 0,
      direction: 'zh_to_en',
      sourceText: item.source,
      sourceTitle: `日常英语｜${groupName}`,
      segments: [
        {
          id: 's1',
          source: item.source,
          reference: item.reference,
          hint: `聚焦：${item.focus}。先判断句子的主干、时态与逻辑关系，再组织目标语言；不要逐词硬译。`,
          referenceExplanation: `### 结构
- 本题重点：${item.focus}
- 先确定主语、谓语与信息重心，再处理修饰成分和逻辑连接。

### 可借鉴表达
${tipLines}

### 为什么这样写
- 参考译文保留了原文的事实、语气与逻辑关系。
- 根据目标语言的常用表达调整了语序和信息重点。`,
        },
      ],
    },
  };
}

async function main() {
  if (ITEMS.length !== 80) {
    throw new Error(`Expected 80 items, got ${ITEMS.length}`);
  }

  const prisma = new PrismaClient();
  try {
    const topics = await prisma.trainingTopic.findMany({
      where: { sceneId: SCENE_ID },
      orderBy: { sortOrder: 'asc' },
      select: { id: true, sortOrder: true, title: true },
    });

    if (topics.length !== 80) {
      throw new Error(`Expected 80 topics in DB, got ${topics.length}`);
    }

    let updated = 0;
    for (let i = 0; i < 80; i++) {
      const item = ITEMS[i];
      const groupName = GROUPS[Math.floor(i / 10)];
      const description = `${groupName}｜${item.focus}｜中文→英文`;
      await prisma.trainingTopic.update({
        where: { id: topics[i].id },
        data: {
          title: item.title,
          description,
          contentConfig: buildConfig(item, groupName),
        },
      });
      updated++;
      if ((i + 1) % 20 === 0) {
        console.log(`Updated ${i + 1}/80...`);
      }
    }

    const sample = await prisma.trainingTopic.findMany({
      where: { sceneId: SCENE_ID },
      orderBy: { sortOrder: 'asc' },
      select: { sortOrder: true, title: true, description: true, contentConfig: true },
      take: 3,
    });
    console.log(`Done. Updated ${updated} topics.`);
    console.log(
      'Sample:',
      sample.map((t) => ({
        sortOrder: t.sortOrder,
        title: t.title,
        description: t.description,
        source: t.contentConfig?.writing?.segments?.[0]?.source,
      })),
    );

    const last = await prisma.trainingTopic.findFirst({
      where: { sceneId: SCENE_ID },
      orderBy: { sortOrder: 'desc' },
      select: { title: true, contentConfig: true },
    });
    console.log('Last:', {
      title: last.title,
      source: last.contentConfig?.writing?.segments?.[0]?.source,
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
