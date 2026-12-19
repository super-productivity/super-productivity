import { EntityState } from '@ngrx/entity';
// import { Label, SingleDataSet } from 'ng2-charts';
import { ChartData } from 'chart.js';

export interface ReflectionEntry {
  text: string;
  created: number;
}

export type ImpactOfWorkRating = 0 | 1 | 2 | 3 | 4 | 5;
export type EnergyCheckinRating = 1 | 2 | 3;

export interface MetricCopy {
  // string date of day
  id: string;

  focusSessions?: number[];

  // Evaluation fields
  notes?: string | null;
  remindTomorrow?: boolean;
  reflections?: ReflectionEntry[];

  // Daily evaluation ratings
  impactOfWork?: ImpactOfWorkRating | null; // 0 clears; 1-5 are ratings
  energyCheckin?: EnergyCheckinRating | null; // 1=exhausted, 2=ok, 3=good

  // TODO remove
  totalWorkMinutes?: number | null; // Total work time in minutes
  // Optional task completion tracking (for future use in productivity)
  completedTasks?: number | null;
  plannedTasks?: number | null;
}

export type Metric = Readonly<MetricCopy>;

export type MetricState = EntityState<Metric>;

export type PieChartData = ChartData<'pie', number[], string>;
export type LineChartData = ChartData<'line', (number | undefined)[], string>;

export interface SimpleMetrics {
  start: string;
  end: string;
  timeSpent: number;
  timeEstimate: number;
  breakTime: number;
  breakNr: number;
  nrOfCompletedTasks: number;
  nrOfAllTasks: number;
  nrOfSubTasks: number;
  nrOfMainTasks: number;
  nrOfParentTasks: number;
  daysWorked: number;
  avgTasksPerDay: number;
  avgTimeSpentOnDay: number;
  avgTimeSpentOnTask: number;
  avgTimeSpentOnTaskIncludingSubTasks: number;
  avgBreakNr: number;
  avgBreakTime: number;
}
