// Plain-words help for Distillation. Typed by step, so a step added to the wizard fails the typecheck until it has a sentence.
// GLOSSARY is exported: the Fine-tuning module shows the same words.
import type { Step } from './distill'

/** One sentence under each step's title. */
export const STEP_HELP: Record<Step, string> = {
  questions: 'Pick the questions a stronger model will answer. Its answers become the dataset: one row is one question and the answer the teacher finally gave.',
  teacher: 'The teacher is the model or assistant that writes the answers to copy. A judge is optional: it grades each answer against a reference answer, so weak ones can be dropped for you.',
  quality: 'Four limits that keep the job fast, cheap and clean. The defaults suit a first try.',
  review: 'Check the summary, then start. The teacher answers in the background and you review its answers on the next page, before anything is exported.',
}

/** What the student will, and will not, learn. Said in the wizard before the job starts. */
export const LEARNS = {
  will: 'The student learns to answer in this style: the wording, the length and the way the teacher puts things.',
  wont: 'It does not learn to use tools or to look things up. That stays with the assistant it runs inside.',
  later: 'So it is judged later inside the assistant, where it still has its knowledge base, not on its own.',
}

/** The same sentences for an import, which asks no model: nothing about teachers, limits or waiting. */
export const IMPORT_HELP: Record<Step, string> = {
  questions: 'Finished question and answer pairs become the dataset as they are: nothing is asked of a model. Say whether the text is private, then review the answers on the next page.',
  teacher: 'Nothing to choose here: the answers are already written, so no model is used.',
  quality: 'Only one setting applies to imported answers: how much is kept back for checking.',
  review: 'Check the summary, then create the dataset. You review its answers on the next page, before anything is exported.',
}

/** What "private" does and does not promise. */
export const PRIVATE_NOTE = 'The questions go only to local models: a private job needs a local teacher and a local judge. An assistant used as the teacher may also run its own tools (search, web) on them.'

export interface Term {
  term: string
  meaning: string
}

export const GLOSSARY: Term[] = [
  { term: 'Teacher', meaning: 'The model or assistant that writes the answers to learn from. Usually a stronger or more expensive one than the student.' },
  { term: 'Student', meaning: 'The smaller or cheaper model that is trained later on those answers, so it can answer in the same style for less. Distillation only makes the dataset; training is the next module.' },
  { term: 'Dataset', meaning: 'The list you get out: each row is one question and the final answer the teacher gave. You can download it as a file.' },
  { term: 'Judge', meaning: 'A second model that grades each answer against a reference answer (wrong, partly right, right). Optional. Without one, you decide by hand which answers to keep.' },
  { term: 'Reference answer', meaning: 'An answer someone already wrote and trusts. It is what a judge compares the teacher with. Questions from a pasted list have none.' },
  { term: 'Split', meaning: 'When you finish, the kept answers are divided into train (what the student learns from) and val (a small share held back to check that it learned). It is not the dev and held-out split of an eval set.' },
  { term: 'Held-out question', meaning: 'A test question of an eval set. It is never used here: any question that matches one is removed, so a later test stays fair.' },
  { term: 'Private', meaning: PRIVATE_NOTE },
]

/** Why the empty state exists: one paragraph on what the module is for. */
export const WHAT_IS =
  'Distillation copies the good answers of a strong model into a dataset. Later, a smaller model can be trained on it to answer in the same style at a fraction of the cost. You choose the questions and the teacher, Kera collects the answers, and you keep the ones you trust.'

/** Said for an import, which has no teacher and no judge. */
export const IMPORT_PRIVATE_NOTE = 'Private data stays on your server: it is kept from hosted models and, unless you allow it, from remote trainers later.'
export const LEARNS_IMPORT = { ...LEARNS, will: 'The student learns to answer in this style: the wording, the length and the way your answers put things.' }
export const IMPORT_GLOSSARY: Term[] = [
  { term: 'Student', meaning: 'The smaller or cheaper model that is trained later on your answers, so it can answer in the same style for less. Distillation only makes the dataset; training is the next module.' },
  { term: 'Dataset', meaning: 'The list you get out: each row is one question and one answer. You can download it as a file.' },
  { term: 'Reference answer', meaning: 'An optional answer someone already wrote and trusts, kept next to the row for you to compare with.' },
  { term: 'Split', meaning: 'When you finish, the kept answers are divided into train (what the student learns from) and val (a small share held back to check that it learned). It is not the dev and held-out split of an eval set.' },
  { term: 'Held-out question', meaning: 'A test question of an eval set. It is never used here: any question that matches one is removed, so a later test stays fair.' },
  { term: 'Private', meaning: IMPORT_PRIVATE_NOTE },
]

/**
 * Words the training pages need, said once here so the two modules explain them the same way. The Fine-tuning module
 * builds its glossary from these; the Distillation glossary above stays as it was.
 */
export const TRAINING_TERMS: Term[] = [
  { term: 'Student', meaning: 'The smaller model that is trained on the kept answers, so it can answer in the same style for less. The trained copy is a new model next to the original; the original is never changed.' },
  { term: 'Adapter', meaning: 'A small add-on file with only what training changed, a few hundred megabytes instead of a whole model. Kera puts it on top of the student when it loads it. The trainer sends it back to Kera with its progress figures.' },
  { term: 'LoRA', meaning: 'The way the training is done: instead of rewriting the whole student, it learns a small adapter. That is why a single rented graphics card is enough, and why it is quick.' },
  { term: 'Epoch', meaning: 'One full pass over every training example. A few passes teach the style; too many make the student remember the examples word for word instead of learning from them.' },
  { term: 'Loss', meaning: 'A score of how far the student still is from the answers it is being taught. It should fall as training goes on. A flat line means it has stopped learning; a falling line is a good sign, not proof that it answers well. The test says that.' },
]
