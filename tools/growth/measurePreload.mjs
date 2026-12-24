import fs from "node:fs";

const outFile = process.env.SUSS_GROWTH_CPU_FILE;
if (outFile !== undefined && outFile !== "") {
  process.on("exit", () => {
    const usage = process.resourceUsage();
    fs.writeFileSync(
      outFile,
      JSON.stringify({
        userUs: usage.userCPUTime,
        systemUs: usage.systemCPUTime,
      }),
    );
  });
}
