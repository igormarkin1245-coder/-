import { CampaignState } from '../types/map';

export const INITIAL_CAMPAIGN: CampaignState = {
  version: 2,
  name: 'Fallout: Equestria - Tactical War Map',
  themeAccent: '#22c55e',
  gridSettings: {
    cellSize: 19,
    opacity: 0.22,
    color: '#22c55e',
    showGrid: true,
    showCoordinates: false,
    showTerritoryOnly: false
  },
  lastUpdated: new Date(0).toISOString(),
  octagons: {},
  labels: []
};
