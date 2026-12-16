import { banPlaceTool, listBansTool, unbanPlaceTool } from "./defs/bans";
import {
  declineFeedbackTool,
  getHistoryTool,
  getPendingFeedbackTool,
  getTeamFeedbackTool,
  reportVisitTool,
  submitFeedbackTool,
} from "./defs/feedback";
import {
  addMemberTool,
  listMembersTool,
  removeMemberTool,
  setMemberRoleTool,
} from "./defs/members";
import {
  addPlaceAliasTool,
  addPlacesTool,
  addPlaceTool,
  getPlaceTool,
  importPlacesTool,
  listPlacesTool,
  removePlaceAliasTool,
  removePlaceTool,
  restorePlaceTool,
  searchMapTool,
  searchPlacesTool,
  updatePlaceTool,
} from "./defs/places";
import { getSettingsTool, updateSettingsTool } from "./defs/settings";
import { getStatsTool } from "./defs/stats";
import {
  confirmChoiceTool,
  explainTool,
  getTodayTool,
  openTodayTool,
  recommendTool,
  rerollTodayTool,
  skipTodayTool,
} from "./defs/today";
import { ToolRegistry } from "./registry";

export function createRegistry(): ToolRegistry {
  return new ToolRegistry([
    // read
    getTodayTool,
    searchPlacesTool,
    listPlacesTool,
    getPlaceTool,
    searchMapTool,
    getStatsTool,
    getHistoryTool,
    explainTool,
    listBansTool,
    getSettingsTool,
    getTeamFeedbackTool,
    recommendTool,
    // lunch flow
    openTodayTool,
    rerollTodayTool,
    confirmChoiceTool,
    skipTodayTool,
    // visits and feedback
    reportVisitTool,
    submitFeedbackTool,
    getPendingFeedbackTool,
    declineFeedbackTool,
    // place management
    addPlaceTool,
    addPlacesTool,
    importPlacesTool,
    updatePlaceTool,
    addPlaceAliasTool,
    removePlaceAliasTool,
    removePlaceTool,
    restorePlaceTool,
    banPlaceTool,
    unbanPlaceTool,
    // settings
    updateSettingsTool,
    // members (admin)
    listMembersTool,
    addMemberTool,
    setMemberRoleTool,
    removeMemberTool,
  ]);
}

export { ToolRegistry } from "./registry";
export * from "./types";
