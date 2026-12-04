## A fake Maywind for the tests: answers GET /v1/c with `config_text` and POST /v1/e with `status`, and keeps what was
## posted.
extends Node

var status := 204
var config_text := '{"v":0,"values":{},"experiments":[]}'
var bodies: Array[String] = []
## The request target of every request, path and query: "/v1/e?k=pk_test".
var targets: Array[String] = []
var port := 0
var endpoint: String:
	get:
		return "http://127.0.0.1:%d" % port

## Each batch posted, parsed.
var posts: Array:
	get:
		return bodies.map(func(b): return JSON.parse_string(b))

## Each event posted: "type:name".
var sent: Array:
	get:
		var out := []
		for p in posts:
			for e in p.events:
				out.append("%s:%s" % [e.type, e.get("name", "")])
		return out
var _server := TCPServer.new()
var _peers: Array = []


func _ready() -> void:
	_server.listen(0, "127.0.0.1")
	port = _server.get_local_port()


func _process(_delta: float) -> void:
	while _server.is_connection_available():
		_peers.append({peer = _server.take_connection(), buf = PackedByteArray()})
	for p in _peers.duplicate():
		var peer: StreamPeerTCP = p.peer
		peer.poll()
		var n := peer.get_available_bytes()
		if n > 0:
			p.buf.append_array(peer.get_data(n)[1])
		var text: String = p.buf.get_string_from_ascii()
		var head := text.find("\r\n\r\n")
		if head < 0:
			continue
		var length := 0
		for line in text.substr(0, head).split("\r\n"):
			if line.to_lower().begins_with("content-length:"):
				length = int(line.split(":")[1].strip_edges())
		if p.buf.size() < head + 4 + length:
			continue
		var path := text.split(" ")[1]
		targets.append(path)
		var code := 200
		var reply := config_text
		if not path.begins_with("/v1/c"):
			bodies.append(p.buf.slice(head + 4, head + 4 + length).get_string_from_utf8())
			code = status
			reply = "" if status == 204 else '{"error":"bad key"}'
		var out := (
			"HTTP/1.1 %d X\r\ncontent-length: %d\r\nconnection: close\r\n\r\n" % [code, reply.to_utf8_buffer().size()]
		)
		peer.put_data((out + reply).to_utf8_buffer())
		_peers.erase(p)
