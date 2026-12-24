export interface Call {
  id: string;
  ticket: string;
  counter: string;
  calledAt: string;
  number?: number;
}

export interface Queue {
  id: string;
  name: string;
  enabled: boolean;
  counters: string[];
  /** The next number as people see it, for example A048. */
  next: string;
  nextNumber: number;
  firstNumber: number;
  lastNumber: number;
  /** The newest call first. */
  calls: Call[];
}
