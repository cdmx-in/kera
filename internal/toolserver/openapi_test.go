package toolserver

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/files"
	"github.com/cdmx-in/kera/internal/settings"
	"github.com/cdmx-in/kera/internal/testdb"
	"github.com/cdmx-in/kera/internal/tools"
)

const petSpec = `{
  "openapi": "3.1.0",
  "paths": {
    "/search": {"get": {"operationId": "search_kb", "summary": "Search the KB", "description": "Full text.",
      "parameters": [{"name": "q", "in": "query", "required": true, "schema": {"type": "string"}, "description": "query text"},
                     {"name": "tags", "in": "query", "schema": {"type": "array", "items": {"type": "string"}}},
                     {"name": "limit", "in": "query", "schema": {"type": "integer", "default": 6}}]}},
    "/pets/{petId}": {
      "parameters": [{"$ref": "#/components/parameters/PetId"}],
      "get": {"operationId": "get_pet"},
      "put": {"operationId": "update_pet", "requestBody": {"required": true, "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Pet"}}}}}
    },
    "/raw": {"post": {"requestBody": {"content": {"application/json": {"schema": {"type": "array", "items": {"type": "string"}}}}}}},
    "/clash/{name}": {"post": {"operationId": "clash", "parameters": [{"name": "name", "in": "path", "schema": {"type": "string"}}],
      "requestBody": {"content": {"application/json": {"schema": {"type": "object", "properties": {"name": {"type": "string"}}}}}}}},
    "/form": {"post": {"operationId": "form_only", "requestBody": {"content": {"multipart/form-data": {"schema": {"type": "object"}}}}}}
  },
  "components": {
    "parameters": {"PetId": {"name": "petId", "in": "path", "required": true, "schema": {"type": "integer"}}},
    "schemas": {
      "Pet": {"type": "object", "required": ["name"], "properties": {"name": {"type": "string"}, "owner": {"$ref": "#/components/schemas/Owner"}}},
      "Owner": {"type": "object", "properties": {"pets": {"type": "array", "items": {"$ref": "#/components/schemas/Pet"}}}}
    }
  }
}`

func TestConvertOpenAPI(t *testing.T) {
	specs, ops, err := ConvertOpenAPI([]byte(petSpec))
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]map[string]any{}
	for _, s := range specs {
		var p map[string]any
		if err := json.Unmarshal(s.Parameters, &p); err != nil {
			t.Fatal(err)
		}
		byName[s.Name] = p
		if s.Name == "search_kb" && s.Description != "Search the KB\nFull text." {
			t.Errorf("description %q", s.Description)
		}
	}
	for _, n := range []string{"search_kb", "get_pet", "update_pet", "post_raw", "clash", "form_only"} {
		if byName[n] == nil {
			t.Fatalf("missing %s in %v", n, byName)
		}
	}
	q := byName["search_kb"]["properties"].(map[string]any)["q"].(map[string]any)
	if q["description"] != "query text" || byName["search_kb"]["required"].([]any)[0] != "q" {
		t.Errorf("search_kb params %v", byName["search_kb"])
	}
	up := byName["update_pet"]
	props := up["properties"].(map[string]any)
	if props["petId"].(map[string]any)["type"] != "integer" || props["name"] == nil {
		t.Errorf("update_pet props %v", props)
	}
	// the Pet -> Owner -> Pet cycle is cut, not looped forever
	owner := props["owner"].(map[string]any)["properties"].(map[string]any)["pets"].(map[string]any)
	if owner["items"] == nil {
		t.Errorf("owner not resolved: %v", owner)
	}
	if req := strings.Join(toStrings(up["required"]), ","); req != "petId,name" {
		t.Errorf("update_pet required %s", req)
	}
	if !ops["post_raw"].BodyWhole || byName["post_raw"]["properties"].(map[string]any)["body"] == nil {
		t.Errorf("non-object body not passed whole: %+v", ops["post_raw"])
	}
	if !ops["clash"].BodyWhole {
		t.Errorf("clashing body should be whole: %+v", ops["clash"])
	}
	if ops["form_only"].Body {
		t.Errorf("form body should be skipped")
	}
}

// Only a GET operation is declared read-only; a test run offers nothing else from an OpenAPI server.
func TestOpenAPIGetIsReadOnly(t *testing.T) {
	specs, _, err := ConvertOpenAPI([]byte(petSpec))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, s := range specs {
		got[s.Name] = s.ReadOnly
	}
	for name, want := range map[string]bool{"search_kb": true, "get_pet": true, "update_pet": false, "post_raw": false, "clash": false} {
		if got[name] != want {
			t.Errorf("%s: ReadOnly = %v, want %v", name, got[name], want)
		}
	}
}

func toStrings(v any) []string {
	var out []string
	arr, _ := v.([]any)
	for _, x := range arr {
		out = append(out, x.(string))
	}
	return out
}

func TestConvertOpenAPIYAML(t *testing.T) {
	specs, _, err := ConvertOpenAPI([]byte("openapi: 3.0.0\npaths:\n  /ping:\n    get:\n      operationId: ping\n"))
	if err != nil || len(specs) != 1 || specs[0].Name != "ping" {
		t.Fatalf("specs %+v err %v", specs, err)
	}
}

func TestOpenAPICall(t *testing.T) {
	var got *http.Request
	var body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/openapi.json":
			if r.Header.Get("Authorization") != "Bearer tok" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = io.WriteString(w, petSpec)
		case "/pets/7":
			got = r.Clone(context.Background())
			b, _ := io.ReadAll(r.Body)
			body = string(b)
			_, _ = io.WriteString(w, `{"content":"saved Rex","parts":[{"type":"cards","items":[]}],"files":["f9"],"images":["i1"]}`)
		case "/search":
			got = r.Clone(context.Background())
			_, _ = io.WriteString(w, `[{"id":1}]`)
		case "/raw":
			w.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = io.WriteString(w, `{"detail":"bad"}`)
		}
	}))
	defer srv.Close()
	s := &Server{m: &Manager{http: srv.Client()}, row: Row{ID: "pets", Kind: "openapi", URL: srv.URL + "/", SpecPath: "openapi.json",
		Auth: Auth{Type: "bearer", key: "tok"}}}
	c, err := s.listOpenAPI(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	var rec recorder
	res, err := s.callOpenAPI(context.Background(), rec.call("update_pet", `{"petId":7,"name":"Rex","extra":1}`), c.ops["update_pet"], "")
	if err != nil {
		t.Fatal(err)
	}
	if got.Method != http.MethodPut || body != `{"name":"Rex"}` || got.Header.Get("Authorization") != "Bearer tok" ||
		got.Header.Get("X-Kera-Chat-Id") != "chat-1" || got.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("request %s %s %v", got.Method, body, got.Header)
	}
	if res.Content != "saved Rex" || len(res.Parts) != 1 || res.Files[0] != "f9" || len(res.Images) != 1 || res.Images[0] != "i1" {
		t.Fatalf("result %+v", res)
	}
	res, _ = s.callOpenAPI(context.Background(), rec.call("search_kb", `{"q":"four eyes","tags":["a","b"],"limit":6}`), c.ops["search_kb"], "")
	if got.URL.RawQuery != "limit=6&q=four+eyes&tags=a&tags=b" || res.Content != `[{"id":1}]` {
		t.Fatalf("query %q content %q", got.URL.RawQuery, res.Content)
	}
	res, _ = s.callOpenAPI(context.Background(), rec.call("post_raw", `{"body":["x"]}`), c.ops["post_raw"], "")
	if !res.IsError || !strings.Contains(res.Content, "HTTP 422") {
		t.Fatalf("error result %+v", res)
	}
	if _, err := s.callOpenAPI(context.Background(), rec.call("update_pet", `{"petId":".."}`), c.ops["update_pet"], ""); err == nil {
		t.Fatal("a .. path parameter was sent")
	}
}

func TestAuthorizeUserOAuthServiceKey(t *testing.T) {
	h := http.Header{}
	s := &Server{row: Row{Auth: Auth{Type: "user_oauth", Provider: "p", Header: "X-Service-Key", key: "svc"}}}
	s.authorize(h, "user-tok")
	if h.Get("Authorization") != "Bearer user-tok" || h.Get("X-Service-Key") != "svc" {
		t.Fatalf("headers %v", h)
	}
	h = http.Header{}
	s.row.Auth.Header, s.row.Auth.key = "", ""
	s.authorize(h, "user-tok")
	if len(h) != 1 {
		t.Fatalf("plain user_oauth sent %v", h)
	}
}

// AlfBoard-shaped upload: a required binary "file" plus a plain text field.
const uploadSpec = `{"openapi":"3.0.3","paths":{"/tasks/{taskId}/attachments":{"post":{"operationId":"postTasksTaskIdAttachments",
  "parameters":[{"name":"taskId","in":"path","required":true,"schema":{"type":"string"}}],
  "requestBody":{"required":true,"content":{"multipart/form-data":{"schema":{"type":"object","required":["file"],"properties":{
    "file":{"type":"string","format":"binary","description":"the file"},
    "for_comment":{"type":"string","description":"send true for a comment"}}}}}}}}}}`

func TestConvertOpenAPIMultipart(t *testing.T) {
	specs, ops, err := ConvertOpenAPI([]byte(uploadSpec))
	if err != nil {
		t.Fatal(err)
	}
	op := ops["postTasksTaskIdAttachments"]
	if !op.Multipart || !op.Body || len(op.Files) != 1 || op.Files[0] != "file" || strings.Join(op.BodyProps, ",") != "file,for_comment" {
		t.Fatalf("operation %+v", op)
	}
	var p map[string]any
	if err := json.Unmarshal(specs[0].Parameters, &p); err != nil {
		t.Fatal(err)
	}
	file := p["properties"].(map[string]any)["file"].(map[string]any)
	if file["type"] != "string" || file["format"] != nil || !strings.Contains(file["description"].(string), "name or id of a file") {
		t.Errorf("file argument %v", file)
	}
	if req := strings.Join(toStrings(p["required"]), ","); req != "taskId,file" {
		t.Errorf("required %s", req)
	}
	if specs[0].ReadOnly {
		t.Error("an upload is not read-only")
	}
}

// An upload sends the bytes of a file of the run, under its own name and type, and refuses any other file.
func TestOpenAPIUpload(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	fs := files.New(pool, settings.New(pool), t.TempDir())
	if _, err := pool.Exec(ctx, `INSERT INTO "user" (id, email, role) VALUES ('u1', 'u1@example.com', 'user'), ('u2', 'u2@example.com', 'user')`); err != nil {
		t.Fatal(err)
	}
	mk := func(user, name, ctype, body string) string {
		f, err := fs.Create(ctx, user, name, ctype, strings.NewReader(body), nil)
		if err != nil {
			t.Fatal(err)
		}
		return f.ID
	}
	old, newest := mk("u1", "report.pdf", "application/pdf", "old"), mk("u1", "report.pdf", "application/pdf", "newest")
	notes := mk("u1", "notes.txt", "text/plain", "hello")
	other := mk("u1", "other.txt", "text/plain", "not in this run")

	var gotPath, gotName, gotType, gotBody, gotComment string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		f, h, err := r.FormFile("file")
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		b, _ := io.ReadAll(f)
		gotName, gotType, gotBody, gotComment = h.Filename, h.Header.Get("Content-Type"), string(b), r.FormValue("for_comment")
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{"file":{"id":"a1"}}`)
	}))
	defer srv.Close()
	s := &Server{m: &Manager{http: srv.Client(), files: fs}, row: Row{ID: "alf", Kind: "openapi", URL: srv.URL}}
	_, ops, _ := ConvertOpenAPI([]byte(uploadSpec))
	op := ops["postTasksTaskIdAttachments"]
	var rec recorder
	call := func(args string, ids ...string) tools.Result {
		c := rec.call(op.Path, args)
		c.FileIDs = ids
		res, err := s.callOpenAPI(ctx, c, op, "")
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	res := call(`{"taskId":"T1","file":"REPORT.pdf","for_comment":"true"}`, old, notes, newest)
	if res.IsError || gotPath != "/tasks/T1/attachments" || gotName != "report.pdf" || gotType != "application/pdf" || gotBody != "newest" || gotComment != "true" {
		t.Fatalf("upload %+v: %s %s %s %q %q", res, gotPath, gotName, gotType, gotBody, gotComment)
	}
	if res = call(`{"taskId":"T1","file":"`+notes+`"}`, old, notes); res.IsError || gotName != "notes.txt" || gotBody != "hello" || gotComment != "" {
		t.Fatalf("by id %+v: %s %q %q", res, gotName, gotBody, gotComment)
	}
	gotName = ""
	if res = call(`{"taskId":"T1","file":"other.txt"}`, old, notes); !res.IsError || !strings.Contains(res.Content, "list_chat_files") || gotName != "" {
		t.Fatalf("a file outside the run was sent: %+v (%q)", res, gotName)
	}
	if res = call(`{"taskId":"T1","file":"other.txt"}`, other); res.IsError {
		t.Fatalf("a file of the run was refused: %+v", res) // sanity: the same file is fine once it is in the run
	}
	// not the caller's file, even when its id is in the run
	foreign := mk("u2", "secret.txt", "text/plain", "u2 only")
	gotName = ""
	if res = call(`{"taskId":"T1","file":"secret.txt"}`, foreign); !res.IsError || gotName != "" {
		t.Fatalf("another user's file was sent: %+v (%q)", res, gotName)
	}
}
