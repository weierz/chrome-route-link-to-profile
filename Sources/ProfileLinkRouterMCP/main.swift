import Foundation
import RouterCore

// An MCP client starts this server and exchanges one JSON-RPC message per line until it
// closes standard input.
let server = MCPServer(paths: .live)
while let line = readLine() {
    if let reply = server.respond(to: line) {
        FileHandle.standardOutput.write(Data((reply + "\n").utf8))
    }
}
