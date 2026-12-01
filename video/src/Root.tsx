import { Composition } from "remotion";
import { AdsTalkShowcase } from "./AdsTalkShowcase";

export const RemotionRoot = () => {
  return (
    <Composition
      id="AdsTalkShowcase"
      component={AdsTalkShowcase}
      durationInFrames={360}
      fps={30}
      width={1280}
      height={720}
    />
  );
};
