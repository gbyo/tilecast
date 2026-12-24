import {
  AppWindow,
  Blocks,
  Building2,
  Bus,
  CalendarDays,
  ChartColumn,
  Clock,
  CloudSun,
  FileText,
  Gauge,
  Globe,
  Image,
  LayoutGrid,
  List,
  Newspaper,
  Palette,
  Presentation,
  QrCode,
  Quote,
  Sheet,
  SquarePlay,
  Table,
  Timer,
  TriangleAlert,
  Type,
  Users,
  Utensils,
  Wifi,
  type LucideIcon,
} from "lucide-react";

/** Icon names that Widget definitions declare. */
const icons: Record<string, LucideIcon> = {
  airtable: Table,
  alert: TriangleAlert,
  building: Building2,
  bus: Bus,
  calendar: CalendarDays,
  "calendar-clock": CalendarDays,
  canva: Palette,
  cards: LayoutGrid,
  chart: ChartColumn,
  clock: Clock,
  cloud_sun: CloudSun,
  gauge: Gauge,
  globe: Globe,
  "google-sheets": Sheet,
  "google-slides": Presentation,
  grafana: ChartColumn,
  image: Image,
  list: List,
  "looker-studio": ChartColumn,
  newspaper: Newspaper,
  notion: FileText,
  "power-bi": ChartColumn,
  qr_code: QrCode,
  quote: Quote,
  smartsheet: Sheet,
  table: Table,
  tableau: ChartColumn,
  text: Type,
  timer: Timer,
  users: Users,
  utensils: Utensils,
  wifi: Wifi,
  youtube: SquarePlay,
};

/** The icon of a Widget with no preview image. */
export function widgetIcon(definition: {
  icon: string;
  runtime: "native" | "web";
}): LucideIcon {
  return (
    icons[definition.icon] ??
    (definition.runtime === "web" ? AppWindow : Blocks)
  );
}
