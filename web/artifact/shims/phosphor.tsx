// Иконки Phosphor из веб-шрифта на CDN, с тем же API, что у @phosphor-icons/react.
type IconProps = { size?: number | string; weight?: "regular" | "bold" | "fill"; className?: string; "aria-hidden"?: boolean | "true" | "false" };

const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

function make(name: string) {
  const cls = kebab(name);
  function Icon({ size = "1em", weight = "regular", className }: IconProps) {
    const base = weight === "bold" ? "ph-bold" : weight === "fill" ? "ph-fill" : "ph";
    return <i className={[base, `ph-${cls}`, className].filter(Boolean).join(" ")} style={{ fontSize: size, display: "inline-block", lineHeight: 1, flexShrink: 0 }} aria-hidden="true" />;
  }
  Icon.displayName = name;
  return Icon;
}

export const ArrowCounterClockwise = make("ArrowCounterClockwise");
export const EyeSlash = make("EyeSlash");
export const Trash = make("Trash");
export const ArrowClockwise = make("ArrowClockwise");
export const ArrowDown = make("ArrowDown");
export const ArrowLeft = make("ArrowLeft");
export const ArrowUp = make("ArrowUp");
export const ArrowsOut = make("ArrowsOut");
export const CaretLeft = make("CaretLeft");
export const CaretRight = make("CaretRight");
export const ChartLineUp = make("ChartLineUp");
export const Check = make("Check");
export const CheckCircle = make("CheckCircle");
export const DeviceMobileCamera = make("DeviceMobileCamera");
export const DownloadSimple = make("DownloadSimple");
export const FileVideo = make("FileVideo");
export const GoogleLogo = make("GoogleLogo");
export const ListBullets = make("ListBullets");
export const Pause = make("Pause");
export const Play = make("Play");
export const ShareNetwork = make("ShareNetwork");
export const SkipBack = make("SkipBack");
export const SkipForward = make("SkipForward");
export const UploadSimple = make("UploadSimple");
export const UserCircle = make("UserCircle");
export const X = make("X");
