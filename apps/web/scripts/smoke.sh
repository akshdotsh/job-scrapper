#!/usr/bin/env bash
# Smoke test for a running BranchRoles site. Run against the scratch database made by
# scripts/smoke-db.ts, never against real data (it clicks an apply link and saves a search).
#   BASE=http://localhost:3917 APP_PASSWORD=... bash apps/web/scripts/smoke.sh
set -u
# Git Bash on Windows rewrites arguments that look like Unix paths; keep "next=/jobs" as typed.
export MSYS2_ARG_CONV_EXCL='next='
BASE="${BASE:-http://localhost:3917}"
PASSWORD="${APP_PASSWORD:?set APP_PASSWORD to the password the server was started with}"
JAR="$(mktemp)"
BODY="$(mktemp)"
FAILS=0
trap 'rm -f "$JAR" "$BODY"' EXIT

pass() { echo "ok    $1"; }
fail() { echo "FAIL  $1"; FAILS=$((FAILS + 1)); }

# check NAME EXPECTED_STATUS PATH [TEXT_THE_BODY_MUST_CONTAIN]
check() {
  local name="$1" want="$2" path="$3" text="${4:-}"
  local got
  got="$(curl -s -o "$BODY" -w '%{http_code}' -b "$JAR" "$BASE$path")"
  if [ "$got" != "$want" ]; then fail "$name: HTTP $got, wanted $want ($path)"; return; fi
  if [ -n "$text" ] && ! grep -qF -- "$text" "$BODY"; then
    fail "$name: HTTP $got but the body lacks \"$text\" ($path)"; return
  fi
  pass "$name: HTTP $got${text:+, contains \"$text\"} ($path)"
}

# header NAME PATH -> prints "STATUS LOCATION"
redirect_of() {
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "${@:2}" "$BASE$1"
}

echo "== without a session"
r="$(redirect_of '/jobs?q=go')"
case "$r" in
  "307 $BASE/login?next=%2Fjobs%3Fq%3Dgo") pass "/jobs redirects to /login with next: $r" ;;
  *) fail "/jobs without a session: $r" ;;
esac
r="$(redirect_of /queue)"
case "$r" in "307 $BASE/login"*) pass "/queue redirects to /login: $r" ;; *) fail "/queue: $r" ;; esac
r="$(redirect_of /out/k3s7r9l2)"
case "$r" in "307 $BASE/login"*) pass "/out redirects to /login: $r" ;; *) fail "/out: $r" ;; esac
got="$(curl -s -o "$BODY" -w '%{http_code}' "$BASE/api/graph?group=skill")"
[ "$got" = "401" ] && pass "/api/graph without a session: HTTP 401" || fail "/api/graph without a session: HTTP $got"
got="$(curl -s -o "$BODY" -w '%{http_code}' "$BASE/api/cities?q=ben")"
[ "$got" = "401" ] && pass "/api/cities without a session: HTTP 401" || fail "/api/cities without a session: HTTP $got"
check "/bot is public" 200 /bot "BranchRolesBot"
check "/login is public" 200 /login "Log in"

echo "== logging in"
curl -s -o "$BODY" "$BASE/login?next=%2Fjobs"
ACTION="$(grep -o 'name="\$ACTION_ID_[0-9a-f]*"' "$BODY" | head -n 1 | sed 's/name="//; s/"$//')"
if [ -z "$ACTION" ]; then fail "no server action id found in the login form"; fi
r="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -c "$JAR" -H "Origin: $BASE" \
  --form-string "$ACTION=" --form-string "password=definitely-wrong" --form-string "next=/jobs" "$BASE/login")"
case "$r" in
  "303 $BASE/login?error=wrong"*) pass "wrong password is refused: $r" ;;
  *) fail "wrong password: $r" ;;
esac
grep -q 'br_session' "$JAR" && fail "a cookie was set for a wrong password" || pass "no session cookie after a wrong password"
r="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -c "$JAR" -H "Origin: $BASE" \
  --form-string "$ACTION=" --form-string "password=$PASSWORD" --form-string "next=/jobs" "$BASE/login")"
case "$r" in "303 $BASE/jobs") pass "login redirects back to the page asked for: $r" ;; *) fail "login: $r" ;; esac
if grep -q '#HttpOnly_.*br_session' "$JAR"; then pass "session cookie set, httpOnly"; else fail "no httpOnly br_session cookie in the jar"; fi

echo "== with a session"
check "home" 200 / "Newest jobs"
check "home counts" 200 / "Jobs by category"
check "search" 200 /jobs "Senior Backend Engineer"
check "search pills" 200 /jobs "Date posted"
check "search preview pane" 200 /jobs "Apply on company site"
check "search stale label" 200 /jobs "Open 60+ days"
check "filtered search" 200 '/jobs?q=backend&remote=remote' "1 result"
check "filtered search heading" 200 '/jobs?q=backend&city=1277333&km=25' "Backend in Bengaluru"
check "search, selected job in the URL" 200 '/jobs?job=k3s7r9l2' "Build the ledger"
check "search, nothing matches" 200 '/jobs?q=zzzzqqqq' "No jobs match these filters"
r="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -b "$JAR" "$BASE/jobs?company=Kestrel+Labs&category=&page=1")"
case "$r" in "307 $BASE/jobs?company=kestrel-labs") pass "form-style URL is cleaned up: $r" ;; *) fail "URL clean-up: $r" ;; esac
check "job page" 200 /job/kestrel-labs/senior-backend-engineer-k3s7r9l2 "Open, checked 3 hours ago"
check "job page JSON-LD" 200 /job/kestrel-labs/senior-backend-engineer-k3s7r9l2 '"@type":"JobPosting"'
check "job page salary in INR" 200 /job/kestrel-labs/senior-backend-engineer-k3s7r9l2 "Salary in INR"
r="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -b "$JAR" "$BASE/job/wrong-company/wrong-title-k3s7r9l2")"
case "$r" in
  "308 $BASE/job/kestrel-labs/senior-backend-engineer-k3s7r9l2") pass "wrong slug redirects to the canonical URL: $r" ;;
  *) fail "canonical redirect: $r" ;;
esac
check "job closed 5 days ago" 200 /job/northwind-health/platform-engineer-cl0sed05 "This job has closed"
check "job closed 40 days ago" 410 /job/northwind-health/site-reliability-engineer-cl0sed40 "no longer available"
check "unknown job" 404 /job/kestrel-labs/nothing-zzzz9999 "Page not found"
check "companies" 200 /companies "Kestrel Labs"
check "companies, YC only" 200 '/companies?yc=1' "1 company"
check "company page" 200 /company/kestrel-labs "Hiring trend, last 90 days"
check "company tech stack" 200 /company/kestrel-labs "Tech stack"
check "explore" 200 /explore "branched by skill"
check "explore first level rendered on the server" 200 /explore "Open branches, as a list"
check "explore by distance without a city" 200 '/explore?group=distance' "Pick a city to branch by distance"
check "graph API, skills" 200 '/api/graph?group=skill' '"id":"g:skill:Go"'
check "graph API, companies of a skill" 200 '/api/graph?group=skill&parent=g:skill:Go' '"label":"Kestrel Labs"'
check "graph API, distance needs an origin" 400 '/api/graph?group=distance' 'origin_required'
check "graph API, distance from a city" 200 '/api/graph?group=distance&city=1277333&km=25' '"label":"Within 10 km"'
check "cities API" 200 '/api/cities?q=ben' '"name":"Bengaluru"'
check "job preview API" 200 /api/jobs/k3s7r9l2 '"applyHref":"/out/k3s7r9l2"'
check "alerts" 200 /alerts "Alerts"
check "add company" 200 /add-company "Find its job board"
check "health" 200 /admin/health "Sources failing longest"
check "health shows the failing source" 200 /admin/health "HTTP 500 from the feed"
check "queue" 200 /queue "Backend role at Northwind"
check "queue screenshot, none stored" 404 /queue/screenshot/1 "no screenshot"
check "pipeline" 200 /pipeline "Applications by status"
check "profile" 200 /profile "Save profile"
check "not found page" 404 /no-such-page "Page not found"

echo "== server actions"
curl -s -o "$BODY" -b "$JAR" "$BASE/jobs?q=backend&remote=remote"
# The hidden action id that belongs to the form holding this button (the last one before it).
ACTION="$(grep -o '\$ACTION_ID_[0-9a-f]*"[^$]*Save this search as an alert' "$BODY" | head -n 1 | sed 's/".*//')"
if [ -z "$ACTION" ]; then
  fail "no action id found for 'Save this search as an alert'"
else
  r="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -b "$JAR" -H "Origin: $BASE" \
    --form-string "$ACTION=" --form-string "q=backend" --form-string "remote=remote" "$BASE/jobs?q=backend&remote=remote")"
  case "$r" in "303 $BASE/alerts?saved=1") pass "saving a search redirects to /alerts: $r" ;; *) fail "save search: $r" ;; esac
  check "the saved search is listed by name" 200 /alerts "Backend: remote"
  check "the saved search links back to the same URL" 200 /alerts '/jobs?q=backend&amp;remote=remote'
  r="$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: $BASE" \
    --form-string "$ACTION=" --form-string "q=backend" "$BASE/jobs?q=backend&remote=remote")"
  case "$r" in 307|303|401|403) pass "the same action without a session is refused: HTTP $r" ;; *) fail "action without a session: HTTP $r" ;; esac
fi

echo "== apply link"
r="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -b "$JAR" "$BASE/out/k3s7r9l2?to=https://evil.example/")"
case "$r" in
  "302 https://jobs.ashbyhq.example/kestrel/123?src=careers&utm_source=branchroles") pass "/out redirects to the stored apply URL with utm_source: $r" ;;
  *) fail "/out: $r" ;;
esac
check "/out for an unknown job" 404 /out/zzzz9999

echo
if [ "$FAILS" -eq 0 ]; then echo "All smoke checks passed."; else echo "$FAILS smoke check(s) failed."; fi
exit "$FAILS"
