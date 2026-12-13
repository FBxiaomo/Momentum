export interface MotionViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export function scanCssText(filePath: string, content: string): MotionViolation[];
export function scanTsText(filePath: string, content: string): MotionViolation[];
export function scanMotionDirectory(dir?: string): {
  filesCount: number;
  violations: MotionViolation[];
};
