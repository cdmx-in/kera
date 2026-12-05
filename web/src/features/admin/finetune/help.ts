// Plain-words help for Fine-tuning. Typed by step, so a step added to the wizard fails the typecheck until it has a sentence.
import { TRAINING_TERMS, type Term } from '../distill/help'
import type { Step } from './finetune'

/** One sentence under each step's title. */
export const STEP_HELP: Record<Step, string> = {
  data: 'Pick the examples the student will learn from: a finished distillation job. Each kept answer is one example. Some are held back to check that it learned.',
  student: 'Pick the small model to train, and how thorough the training should be. The defaults suit a first try, and the original model is never changed.',
  test: 'The trained model is tested before anyone can use it: it answers held-out questions inside the assistant you choose, next to the assistant as it is. It never goes live by itself.',
  start: 'Training runs on a GPU you rent or own. Kera gives you one command to paste there; the progress then shows on the next page.',
}

/** Why the page exists, for the empty state. */
export const WHAT_IS =
  'Fine-tuning teaches a small model to answer the way a stronger one did. It learns from the answers you kept in a distillation job, so the small model can later answer in that style for much less. Kera tests the result on held-out questions, and nothing goes live until you press Deploy.'

/** What happens, in order, for the empty state. */
export const HOW_IT_GOES = [
  'Choose a finished distillation job, a small model to train and an assistant to test it in.',
  'Paste one command on a GPU machine. It trains and sends the result back.',
  'Kera tests the new model on held-out questions. You read the result and decide to deploy.',
]

/** The honest note about where the data goes. */
export const LEAVES_NOTE = 'The examples leave this server. The trainer downloads them to the machine you run it on, and the machine\'s owner could read them. The trainer sends Kera its progress figures and the finished model, and talks only to your Kera address and to Hugging Face, where it downloads the student from.'
export const PRIVATE_REMOTE_NOTE = 'This data is private. By default it is not sent to a rented machine. Only send it to a machine you trust, such as one you own or a provider\'s dedicated option, and not to a shared marketplace host.'
export const COST_HINT = 'A small job usually takes about an hour, and a larger one several. Rented GPUs are billed by the hour and the price differs by provider: check yours before you start, and stop the machine when the trainer says it is done. A forgotten machine keeps billing.'
export const SAFE_NOTE = 'The result is not trusted because a rented machine made it. Kera adds it as a hidden model, tests it, and only you can deploy it.'

export const GLOSSARY: Term[] = [
  ...TRAINING_TERMS,
  { term: 'Trainer', meaning: 'A small program in a container that you start on a GPU machine with one command. It fetches the examples from Kera, trains the student, and sends Kera its progress and the finished model. It talks only to your Kera address and to Hugging Face.' },
  { term: 'Held-out question', meaning: 'A test question of an eval set. The student never trains on one, so the test stays fair.' },
  { term: 'Verdict', meaning: 'Better, worse or can\'t tell, from comparing the new model with the assistant as it is on the held-out questions. With few questions, "can\'t tell" is a common and honest answer.' },
]

/** What the delete dialog says. */
export const DELETE_BODY = 'The job and its results are removed, and so is any file Kera still holds for it. A model that was never deployed is removed from the model server too. A model already deployed stays.'
