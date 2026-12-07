export type AnalysisStage =
  | 'workspace-discovery'
  | 'cache-verification'
  | 'input-tracking'
  | 'source-parsing'
  | 'dependency-resolution'
  | 'graph-construction'
  | 'architecture-classification'
  | 'rule-evaluation'
  | 'freshness-verification'
  | 'snapshot-publication';

export type AnalysisProgressEvent =
  | {
      readonly type: 'stage-start';
      readonly stage: AnalysisStage;
      readonly message: string;
    }
  | {
      readonly type: 'stage-complete';
      readonly stage: AnalysisStage;
      readonly message: string;
    }
  | {
      readonly type: 'progress';
      readonly stage: AnalysisStage;
      readonly completed?: number;
      readonly total?: number;
      readonly message?: string;
    };

export type AnalysisProgressCallback = (event: AnalysisProgressEvent) => void;
