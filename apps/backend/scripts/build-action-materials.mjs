import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';

const root = path.resolve('c:/Users/z1309/Desktop/work/speakGuild/apps/docs-md/学习包/常用动词300个 高频核心');
const learningMd = path.join(root, '行动、尝试与完成.learning.md');
const outPath = path.join(root, '行动、尝试与完成.learning/00-materials.yaml');

const vocabulary = [
  'start', 'begin', 'continue', 'stop', 'finish', 'complete', 'manage', 'attempt', 'achieve',
  'succeed', 'fail', 'improve', 'develop', 'build', 'create', 'produce', 'prepare', 'organize',
  'solve', 'handle', 'deal', 'fix', 'repair', 'check', 'practice',
  'start over', 'start again', 'start small', 'get started', 'start out', 'start from scratch',
  'start with the basics', 'begin again', 'begin by', 'begin with', 'begin to realize',
  'begin to take shape', 'continue working', 'continue to grow', 'continue as planned',
  'continue where we left off', 'stop working', 'stop trying', 'stop immediately',
  'never stop learning', 'stop halfway', 'finish work', 'finish reading', 'finish early',
  'finish on time', 'finish off', 'successfully complete', 'complete the setup',
  'complete the process', 'complete the final step', 'barely manage', 'finally manage',
  'manage well', 'manage your time', 'manage expectations', 'manage without',
  'attempt to solve', 'attempt the climb', 'make an attempt', 'achieve a goal',
  'achieve better results', 'achieve fluency', 'achieve balance', 'hard to achieve',
  'succeed in', 'eventually succeed', 'succeed against the odds', 'be likely to succeed',
  'fail to', 'fail badly', 'fail to meet', 'never fail to', 'gradually improve', 'greatly improve',
  'improve efficiency', 'improve quality', 'improve on', 'develop a habit', 'develop skills',
  'develop into', 'further develop', 'build confidence', 'build a habit', 'build trust', 'build on',
  'build from scratch', 'build up', 'create value', 'create content', 'create opportunities',
  'create demand', 'produce results', 'produce evidence', 'produce content', 'mass-produce',
  'prepare in advance', 'well prepared', 'be prepared to', 'prepare for',
  'organize your thoughts', 'well organized', 'organize by', 'organize into groups',
  'solve a problem', 'completely solve', 'be hard to solve', 'handle well', 'handle pressure',
  'handle responsibility', 'too much to handle', 'deal with', 'deal effectively with',
  'deal with it', 'hard to deal with', 'fix a bug', 'fix a mistake', 'get something fixed',
  'fix things', 'repair damage', 'repair a relationship', 'repair under warranty',
  'double-check', 'check carefully', 'check your work', 'check for errors', 'check with',
  'practice speaking', 'practice regularly', 'practice out loud', 'practice on your own',
  'project', 'process', 'goal', 'target', 'task', 'setup', 'registration', 'outline',
  'prototype', 'bug', 'logs', 'scratch', 'basics', 'progress', 'fluency', 'confidence',
  'habit', 'balance', 'evidence', 'complaints', 'deadline', 'warranty', 'gradually', 'seriously',
  'barely', 'finally', 'immediately', 'consistently', 'unexpectedly',
];

const manual = {
  "I started learning English seriously last year.": 'started learning English',
  "It started to rain.": 'started to rain',
  "They started a new project.": 'started a new project',
  "Let's start with the basics.": 'start with the basics',
  "We need to start from scratch.": 'start from scratch',
  "I made a mistake, so I had to start over.": 'had to start over',
  "Let's start again from the beginning.": 'start again from the beginning',
  "It's better to start small.": 'better to start small',
  "Let's get started.": "let's get started",
  "The project started out as a small experiment.": 'started out as a small experiment',
  "She continued working.": 'continued working',
  "Prices continue to rise.": 'continue to rise',
  "Let's continue with the next topic.": 'continue with the next topic',
  "He stopped talking.": 'stopped talking',
  "We stopped to rest.": 'stopped to rest',
  "Nothing could stop her from trying.": 'stop her from trying',
  "I finished the report.": 'finished the report',
  "I finished reading the book.": 'finished reading the book',
  "I managed to finish on time.": 'managed to finish on time',
  "I barely managed to catch the train.": 'barely managed to catch the train',
  "He attempted to open the door.": 'attempted to open the door',
  "She succeeded in solving the problem.": 'succeeded in solving the problem',
  "He failed to notice the mistake.": 'failed to notice the mistake',
  "We need to deal with this problem.": 'deal with this problem',
  "We need to fix the problem.": 'fix the problem',
  "Check that the door is locked.": 'check that the door is locked',
  "I practice English every day.": 'practice English every day',
};

function shorten(s) {
  const raw = s.replace(/\.$/, '').trim();
  if (manual[raw + '.'] || manual[raw]) return manual[raw + '.'] || manual[raw];
  let t = raw
    .replace(/^Let’s /, "let's ")
    .replace(/^Let's /i, "let's ");
  const strip =
    /^(I|We|They|She|He|It|You|My|Our|The|A|An|Even|After|Before|Sometimes|Nothing|Nobody|People|Success|Consistency|Real|Small|Learning|Good|Restarting|Practice|Checking|Follow|Complete|Prepare|Stop|Begin|Check|Handle|Try|Never|Don't|Can you|Please|What time|Are you|Have you|Give me|Let me|I'll|We need|You need|You can't|You don't|We were|We're|I was|I want|I always|I usually|I spent|I fixed|I need|I attempted|I managed|I failed|I practice|I've|We built|We created|We solved|We improved|We organized|We completed|We stopped|We started|We finished|We dealt|We fixed|We repaired|Automation|Prices|Preparing|It's better to|It's difficult to|The lesson|The plan|The work|The company|The event|The debate|The update|The team|The factory|The change|The treatment|The device|The panels|The system|The model|The band|Each project|Trust takes|Regular practice|Practice helps|Confidence develops|A simpler approach|If you keep|Begin by)\s+/i;
  const m = t.match(strip);
  if (m) t = t.replace(strip, '');
  t = t.replace(/^to /i, '');
  return t.toLowerCase() === t ? t : t.charAt(0).toLowerCase() + t.slice(1);
}

const src = yaml.load(fs.readFileSync(learningMd, 'utf8'), { schema: yaml.JSON_SCHEMA });
const seen = new Set();
const chunks = [];
for (const c of src.learning.chunks) {
  const short = shorten(c);
  if (!short || short.length > 60 || short.split(' ').length > 10) continue;
  if (seen.has(short)) continue;
  seen.add(short);
  chunks.push(short);
}
if (chunks.length < 220) {
  throw new Error(`Only ${chunks.length} chunks after shorten; need 220+`);
}

const patterns = [
  'Start by [doing].',
  'Begin with [something].',
  'Continue [doing].',
  'Stop [doing] and [do].',
  'Stop to [do].',
  'Finish [doing].',
  'Manage to [do].',
  'Attempt to [do].',
  'Succeed in [doing].',
  'Fail to [do].',
  'Achieve [something].',
  'Deal with [something].',
  'I need to [do].',
  'Prepare for [something].',
  'Organize [something] by [criterion].',
  'Build [something] from scratch.',
  'I improved [something] by [doing].',
  'Check whether [clause].',
];

const chunkSet = new Set(chunks);
const chunkModels = src.learning.chunk_models.map((m) => {
  let ex = m.examples?.[0];
  if (ex) ex = shorten(ex);
  if (!ex || !chunkSet.has(ex)) {
    const hit = chunks.find((c) => c.startsWith(m.structure.split(' ')[0]) || c.includes(m.structure.split(' ')[0]));
    ex = hit || chunks[0];
  }
  return { structure: m.structure, meaning: m.meaning, examples: [ex] };
});

const doc = {
  learning: {
    vocabulary,
    chunks,
    patterns,
    chunk_models: chunkModels,
    exercises: { enabled: true, pipeline: [] },
  },
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, yaml.dump(doc, { lineWidth: -1, noRefs: true }), 'utf8');
const L = doc.learning;
console.log({ v: L.vocabulary.length, c: L.chunks.length, p: L.patterns.length, m: L.chunk_models.length, en: L.exercises.enabled });