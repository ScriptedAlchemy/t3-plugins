"use strict";
exports.ids = ["n"];
exports.modules = {
"x"(__unused_rspack_module, __webpack_exports__, __webpack_require__) {
__webpack_require__.r(__webpack_exports__);
const RECALL_MIN_MATCHED_TERMS = 3;
const RECALL_MIN_COVERAGE = 0.3;
const RECALL_MIN_MESSAGE_COVERAGE = 0.028;
const eligibleForRecall = (candidate)=>!candidate.restated && (candidate.matches >= RECALL_MIN_MATCHED_TERMS || candidate.longCjkMatch) && Math.max(candidate.queryCoverage, candidate.factCoverage) >= RECALL_MIN_COVERAGE && candidate.queryCoverage >= RECALL_MIN_MESSAGE_COVERAGE;
function planMemory(input) {
    return input.candidates.map((candidate, index)=>({
            index,
            eligible: eligibleForRecall(candidate),
            relevance: Math.max(candidate.queryCoverage, candidate.factCoverage)
        })).sort((left, right)=>right.relevance - left.relevance).map(({ index, eligible })=>({
            index,
            eligible
        }));
}

__webpack_require__.d(__webpack_exports__, {
}, {
  eligibleForRecall: eligibleForRecall,
  planMemory: planMemory
});


},

};
;