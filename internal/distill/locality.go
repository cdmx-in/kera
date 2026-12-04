package distill

import (
	"context"

	"github.com/cdmx-in/kera/internal/auth"
)

// checkLocality keeps the questions of a private job on local models. Like the improver's rule, the server decides:
// a private job needs a local teacher and, when it has one, a local judge, because the questions go to the teacher
// and the teacher's answers and the references go to the judge. That is all it promises: an assistant used as the
// teacher may still run its read-only tools (search, web, embeddings) on the question, and those can reach hosted
// services. A public job may use any model. It is checked when a job is made and again when it starts, because a
// model's connection can change in between. An import has no models.
func checkLocality(ctx context.Context, m Models, u *auth.User, locality, teacher, judge string) error {
	for _, c := range []struct{ field, id string }{{"teacher_model", teacher}, {"judge_model", judge}} {
		if c.id == "" {
			continue
		}
		local, err := m.Local(ctx, u, c.id)
		if err != nil {
			return bad(c.field, c.id+": "+err.Error())
		}
		if locality == "private" && !local {
			return bad(c.field, c.id+" is a hosted model, but this data is private: private data goes only to local models. Pick a local model, or declare the data public")
		}
	}
	return nil
}
