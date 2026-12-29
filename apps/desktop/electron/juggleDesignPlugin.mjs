import { prepareDeclaration, readDeclarationState } from "./desktopDeclarationPlugin.mjs";
import { assertJuggleDesignDeclaration, juggleDesignDeclaration, juggleDesignDeclarationFile,
  juggleDesignPluginId as id } from "./juggleDesignDeclaration.mjs";

export { juggleDesignDeclaration, juggleDesignPluginId, juggleDesignVersion } from "./juggleDesignDeclaration.mjs";

const spec = { id, prefix: "JUGGLE_DESIGN_PLUGIN", declarationFile: juggleDesignDeclarationFile,
  maxBytes: juggleDesignDeclaration().length, validate: assertJuggleDesignDeclaration };
export const prepareJuggleDesignInstallation = (directory, input) => prepareDeclaration(spec, directory, input);
export async function readJuggleDesignVerifiedState(options) {
  const status = await readDeclarationState(spec, options);
  return { ...status, enabled: status.verifiedInstalled };
}
