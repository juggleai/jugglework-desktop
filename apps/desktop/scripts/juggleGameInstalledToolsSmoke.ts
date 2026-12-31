// Spawned only by the isolated Electron smoke with an installed service selected by its registry.
import assert from "node:assert/strict";
import { JuggleWorkJuggleGame } from "../../server/src/opencode-plugins/jugglework-jugglegame.js";

try {
  const [directory, sessionID, id, revision, mode] = process.argv.slice(2);
  const { tool } = await JuggleWorkJuggleGame({ directory });
  const read = async (session: string) => JSON.parse(await tool.jugglegame_read_file.execute(
    { id, path: "index.html" }, { sessionID: session },
  ));
  const project = JSON.parse(await tool.jugglegame_get_game.execute({ id }, { sessionID }));
  if (mode === "removed") {
    assert.equal(project.code, "GAME_PLUGIN_NOT_INSTALLED");
    console.log("PASS removed desktop service unavailable");
  } else {
    assert.equal(project.ok, true, JSON.stringify(project));
    assert.equal(project.game.revision, revision);
    const file = await read(sessionID);
    assert.equal(file.ok, true);
    assert.match(file.text, /id="game"/);
    assert.equal((await read("ses_unboundSmoke1234")).code, "GAME_PROJECT_NOT_BOUND");
    console.log("PASS installed desktop tool path and unbound-session refusal");
  }
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
