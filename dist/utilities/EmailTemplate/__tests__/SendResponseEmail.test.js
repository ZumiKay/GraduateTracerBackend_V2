"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const SendResponseEmail_1 = require("../SendResponseEmail");
describe("generateResponseHTML", () => {
    test("escapes form and respondent text so it can't inject HTML", () => {
        const payload = `<img src=x onerror="alert(1)"><script>fetch('/x')</script>`;
        const html = (0, SendResponseEmail_1.generateResponseHTML)({ title: payload, totalscore: 10 }, {
            _id: "r1",
            respondentName: payload,
            respondentEmail: payload,
            responseset: [
                {
                    questionId: { title: { text: payload }, type: "text" },
                    answer: payload,
                    score: 1,
                },
            ],
        });
        expect(html).not.toContain("<script>");
        expect(html).not.toContain("<img");
        expect(html).toContain("&lt;script&gt;");
        expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    });
});
