export class TeamLoader {
  /**
   * Get display name for a team number
   * Returns the team name if available, otherwise returns #<team-number>
   */
  static getTeamDisplay(teamNumber: string, teamMap: Map<string, string>): string {
    const name = teamMap.get(teamNumber)
    return name || `#${teamNumber}`
  }
}
