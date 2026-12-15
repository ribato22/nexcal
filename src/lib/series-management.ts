export type SeriesVisit = {
  id: string;
  date: string;
  time: string;
  originalDate: string;
  price: number;
  excluded: string | null;
  canReschedule: boolean;
  providerName: string;
  serviceName: string;
};

export type SeriesPlan = {
  version: string;
  patientName: string;
  providerName: string;
  serviceName: string;
  visits: SeriesVisit[];
  source: { date: string; paid: number; receiptCount: number; settled: boolean };
};

export type SeriesProposal = SeriesVisit & {
  targetDate: string;
  targetTime: string | null;
  availableTimes: string[];
  status: "MOVE" | "CANCEL" | "KEEP" | "BUSY" | "EXCLUDED";
};
