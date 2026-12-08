local function pack(v, e) return { value = v, err = e } end
rex.action{ name = "f_input", title = "F Input", run = function(ctx)
  return pack(rex.ui.input{ title = "Branch name", placeholder = "feature/x", value = "main", confirm = "Create" })
end }
rex.action{ name = "f_pick", title = "F Pick", run = function(ctx)
  return pack(rex.ui.pick{ title = "Pick one", items = {
    { id = "a", title = "Alpha", subtitle = "first", icon = "terminal" },
    { id = "b", title = "Beta", icon = "branch", detail = "M" },
    { id = "c", title = "Gamma", icon = "nonesuch" } } })
end }
rex.action{ name = "f_multi", title = "F Multi", run = function(ctx)
  return pack(rex.ui.pick{ title = "Pick several", confirm = "Stage", multiple = true, items = {
    { id = "a", title = "a.txt", icon = "document", selected = true },
    { id = "b", title = "b.txt", icon = "document" },
    { id = "c", title = "c.txt", icon = "document" } } })
end }
rex.action{ name = "f_other", title = "F Other", run = function(ctx)
  return pack(rex.ui.pick{ title = "Pick or type", allow_other = true, items = {
    { id = "x", title = "Existing" } } })
end }
rex.action{ name = "f_short", title = "F Short", run = function(ctx)
  return pack(rex.ui.input{ title = "Short timeout", timeout = 2 })
end }
rex.action{ name = "f_cross", title = "F Cross", run = function(ctx, args)
  local s = rex.server(args.target)
  local v, e = s.call("server.version")
  local bad, be = s.call("client.inspect", { client_id = "client:00000000-0000-0000-0000-000000000000" })
  return { version = v and v.rex_version or v, err = e, bad = bad, bad_err = be }
end }
rex.action{ name = "f_whoami", title = "F Who Am I", run = function(ctx) return "srv1" end }

