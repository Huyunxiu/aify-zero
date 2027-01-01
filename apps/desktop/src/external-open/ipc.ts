import { IPC_CHANNELS } from "@workspace/shared/constants";
import {
  ExternalOpenQuerySchema,
  OpenPathWithAppInputSchema,
  ShowItemInFolderTargetSchema,
} from "@workspace/shared/desktop-open";
import type { IpcMain, IpcMainInvokeEvent } from "electron";

import type { ExternalOpenService } from "./service";

export interface InstallExternalOpenIpcOptions {
  readonly ipcMain: Pick<IpcMain, "handle">;
  readonly assertTrustedFrame: (
    event: IpcMainInvokeEvent,
    action: string
  ) => void;
  readonly service: ExternalOpenService;
}

/** Register External Open IPC channels behind trusted-frame and Zod guards. */
export function installExternalOpenIpc({
  assertTrustedFrame,
  ipcMain,
  service,
}: InstallExternalOpenIpcOptions): void {
  ipcMain.handle(IPC_CHANNELS.LIST_OPEN_APPS, async (event, rawQuery) => {
    assertTrustedFrame(event, "listOpenApps request");
    const query = ExternalOpenQuerySchema.parse(rawQuery);
    return await service.listApps(query);
  });

  ipcMain.handle(IPC_CHANNELS.OPEN_PATH_WITH_APP, async (event, rawInput) => {
    assertTrustedFrame(event, "openPathWithApp request");
    const input = OpenPathWithAppInputSchema.parse(rawInput);
    await service.openPathWithApp(input);
  });

  ipcMain.handle(IPC_CHANNELS.SHOW_ITEM_IN_FOLDER, (event, rawTarget) => {
    assertTrustedFrame(event, "showItemInFolder request");
    const targetPath = ShowItemInFolderTargetSchema.parse(rawTarget);
    service.showItemInFolder(targetPath);
  });
}
