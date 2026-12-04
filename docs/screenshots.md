# Screenshots

More of the demo workspace of a made-up company; the main ones are in the [README](../README.md#screenshots). They follow your light or dark theme.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/admin-dark.png">
        <img src="images/admin-light.png" alt="Admin settings on the Guardrails tab with personal data, prompt injection and blocklist options" width="100%">
      </picture>
      <br>
      <sub><b>Admin.</b> Settings, here the guardrails every model call goes through.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/pipeline-run-dark.png">
        <img src="images/pipeline-run-light.png" alt="A failed pipeline run with the error in plain words and the last log lines, above the flow of steps with the build step in red" width="100%">
      </picture>
      <br>
      <sub><b>A failed run.</b> The flow of steps, the step that broke and why.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/knowledge-dark.png">
        <img src="images/knowledge-light.png" alt="A knowledge collection called Product docs with five indexed Markdown files" width="100%">
      </picture>
      <br>
      <sub><b>Knowledge.</b> A collection of files, indexed for hybrid search.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/assistants-dark.png">
        <img src="images/assistants-light.png" alt="The Workspace models page listing six assistant presets as cards with their knowledge and tool counts" width="100%">
      </picture>
      <br>
      <sub><b>Assistants.</b> Presets with their own prompt, tools and knowledge.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/cowork-dark.png">
        <img src="images/cowork-light.png" alt="The Cowork task list with tasks that are running, waiting for input, done and failed" width="100%">
      </picture>
      <br>
      <sub><b>Cowork.</b> Tasks that run on their own, finish, or wait for an answer.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/scheduled-dark.png">
        <img src="images/scheduled-light.png" alt="The Scheduled tab with five scheduled tasks, their next and last runs, and one failed run with its reason" width="100%">
      </picture>
      <br>
      <sub><b>Scheduled tasks.</b> A timetable per task, and the reason when a run fails.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/pipelines-dark.png">
        <img src="images/pipelines-light.png" alt="The Pipelines page with five pipelines in different states: failed, late, warning, never run and OK, each with its last run" width="100%">
      </picture>
      <br>
      <sub><b>Pipelines.</b> Collections kept in sync with their sources, and which runs failed or are late.</sub>
    </td>
    <td width="50%"></td>
  </tr>
</table>

Run times, a run in progress, a run waiting for a runner and the step that failed are in [Pipelines in pictures](pipelines.md#pipelines-in-pictures).
