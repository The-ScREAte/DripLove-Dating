type AnswerQuality = 'optimal' | 'acceptable' | 'poor';

export interface Scenario {
  id: number;
  personality: string;
  situation: string;
  options: string[];
  correctIndex: number;
  quality?: AnswerQuality; // quality of the correct answer
  /**
   * How hard the moment is: 1 = a clear best reply, 2 = a real-life moment with a few tempting replies,
   * 3 = delicate or subtle, where the best reply has an extra edge. Missing means 1 (the original packs).
   * The levels use it: low levels lean on tier 1, high levels on tier 3.
   */
  tier?: 1 | 2 | 3;
  feedback: {
    correct: string;
    incorrect: string;
  };
}

export interface ScenarioPack {
  packId: number;
  scenarios: Scenario[];
}
