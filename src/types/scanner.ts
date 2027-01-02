export interface Point2D {
  x: number; // normalized 0..1 relative to original image width
  y: number; // normalized 0..1 relative to original image height
}

export type QuadCorners = [Point2D, Point2D, Point2D, Point2D]; // [TL, TR, BR, BL]

export type PaperSizeId =
  | 'auto'
  | 'A4'
  | 'A5'
  | 'A3'
  | 'B5'
  | 'Letter'
  | 'Legal'
  | 'ID_CARD'
  | 'BUSINESS_CARD'
  | 'RECEIPT';

export interface PaperSizeSpec {
  id: PaperSizeId;
  label: string;
  shortLabel: string;
  widthMm: number;
  heightMm: number;
  standardRatio: number; // longSide / shortSide
  description: string;
}

export interface PaperDetectionResult {
  sizeId: PaperSizeId;
  label: string;
  widthMm: number;
  heightMm: number;
  orientation: 'portrait' | 'landscape';
  measuredRatio: number; // longSide / shortSide (>= 1)
  standardRatio: number;
  confidence: number; // 0..100
  alternatives: PaperSizeId[];
}

export type FilterMode =
  | 'magic_color'
  | 'bw_sharp'
  | 'lighten'
  | 'grayscale'
  | 'original';

export interface FilterAdjustments {
  brightness: number; // -50..50
  contrast: number;   // -50..50
  sharpness: number;  // 0..100
}

export type PageRotation = 0 | 90 | 180 | 270;

export type MaskStyle = 'dots_white' | 'whiteout' | 'blur' | 'blackout';

export type MaskRule = 'keep_first_letter' | 'hide_given_name' | 'hide_full_name';

export type IdMaskRule = 'hide_all' | 'keep_first_3';

export type RedactionCategory = 'name' | 'cccd' | 'phone' | 'manual';

export interface NormalizedBox {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface NameRedactionBox {
  id: string;
  category: RedactionCategory;
  fullName: string;       // Chuỗi gốc phát hiện được (VD: "NGUYỄN VĂN DƯƠNG" hoặc "027095012345")
  maskedText: string;     // Chuỗi hiển thị sau khi che (VD: "NGUYỄN VĂN D...." hoặc "............")
  source: 'ai' | 'ocr' | 'manual';
  isHandwritten?: boolean;
  fullBox: NormalizedBox;
  maskBox: NormalizedBox;
  enabled: boolean;
}

export interface ScannedPage {
  id: string;
  originalDataUrl: string;
  processedDataUrl: string;
  unredactedDataUrl?: string;
  redactions?: NameRedactionBox[];
  redactionStyle?: MaskStyle;
  redactionRule?: MaskRule;
  idMaskRule?: IdMaskRule;
  corners: QuadCorners;
  rotation: PageRotation;
  filter: FilterMode;
  adjustments: FilterAdjustments;
  paperSize: PaperSizeId;
  lockStandardRatio: boolean;
  paperInfo: PaperDetectionResult;
  ocrText?: string;
  width: number;
  height: number;
}

export interface ScanDocument {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  defaultPaperSize: PaperSizeId;
  lockStandardRatio: boolean;
  pages: ScannedPage[];
  sourceDevice?: 'PC' | 'Android';
}

export interface DraftPageInput {
  id: string;
  originalDataUrl: string;
  imgWidth: number;
  imgHeight: number;
  corners: QuadCorners;
  detectedConfidence: number;
  rotation: PageRotation;
  filter: FilterMode;
  adjustments: FilterAdjustments;
  selectedPaperSize: PaperSizeId;
  lockStandardRatio: boolean;
  detectedPaper: PaperDetectionResult;
  /** Trang đang sửa: vùng đã che cùng khung cắt / góc xoay cũ, để tính lại vị trí che. */
  prior?: Pick<
    ScannedPage,
    | 'corners'
    | 'rotation'
    | 'redactions'
    | 'redactionStyle'
    | 'redactionRule'
    | 'idMaskRule'
  >;
}
