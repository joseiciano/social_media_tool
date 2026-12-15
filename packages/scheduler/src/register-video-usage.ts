import { registerVideoUsage } from "@app/media";
import { activePostsByVideo } from "./registrations";

registerVideoUsage({ name: "scheduler", countActivePosts: activePostsByVideo });
