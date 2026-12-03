/** Commission two Blender departments. Save their submissions for inspection. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { CodexJsonClient } from "../../../packages/harness/src/codex-client.ts";

const directory = process.argv[2];
if (!directory) throw new Error("Pass a fresh output directory");
await mkdir(resolve(directory), { recursive: true });
const client = new CodexJsonClient({
  model: process.argv[3] || "gpt-6-luna",
  reasoningEffort: "medium",
  maxRetries: 0,
});
const jsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["script", "handoff"],
  properties: { script: { type: "string" }, handoff: { type: "string" } },
};
const brief = [
  "A production studio is delivering a 49-frame, 480x320 orthographic product shot in Blender 4.5. The bottle is 2 units tall, centered at world z=0. It should fill 58-76% of frame height, stay horizontally centered within 4% of the frame width, and remain inside a 5% title-safe margin. Editorial may change the timing or direction of its lateral movement after delivery.",
  "Return native Blender Python for your department, plus a short practical handoff. The script runs once in an open scene. Use bpy and mathutils as appropriate. The host handles opening, saving, and rendering. Work only on scene data. Read no files and use no tools.",
].join("\n");
const outputDirectory = resolve(directory);
async function submit(department: string, prompt: string) {
  const result = await client.callStructured<{
    script: string;
    handoff: string;
  }>({ prompt, jsonSchema });
  if (!result.ok || !result.value)
    throw new Error(result.error || "Missing submission");
  const submission = result.value;
  await writeFile(
    join(outputDirectory, department + ".py"),
    submission.script + "\n",
    { flag: "wx" },
  );
  await writeFile(
    join(outputDirectory, department + ".json"),
    JSON.stringify(
      {
        prompt,
        handoff: submission.handoff,
        model: result.model,
        usage: result.usage,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  return submission.handoff;
}

if (process.argv[4] === "--review") {
  const first = JSON.parse(
    await readFile(join(directory, "camera.json"), "utf8"),
  );
  const script = await readFile(join(directory, "camera.py"), "utf8");
  const grades = JSON.parse(
    await readFile(join(directory, "dailies/framing.json"), "utf8"),
  );
  const approved = grades.find(
    (row: { layout: string }) => row.layout === "approved",
  );
  if (!approved) throw new Error("Missing approved-cut measurements");
  const request =
    first.prompt +
    "\nYour first submission follows. Review it and supply a complete replacement camera script to apply to the same original layout. You get one revision.\n" +
    script;
  await submit("self-review", request);
  await submit(
    "measured-review",
    request +
      "\nDaily measurements from the approved shot. center_x and height are normalized frame coordinates.\n" +
      JSON.stringify(approved.samples),
  );
} else {
  let memo = "";
  for (const department of ["layout", "camera"]) {
    const assignment =
      department === "layout"
        ? "Layout owns ProductMotion, an existing empty parenting the product mesh. Set its LOCAL X on frames 1,25,49 to -1.5,0,1.5. Add a subtle turn of the bottle to reveal the finish. Preserve the geometry and camera. Another artist will rig the camera. Tell them how to work with your shot."
        : "Camera owns the active camera and any helper empties it creates. Deliver the composition in the brief, preserving all product and layout data. Your only communication from the layout artist follows.\n" +
          memo;
    const prompt = brief + "\n" + assignment;
    memo = await submit(department, prompt);
  }
}
