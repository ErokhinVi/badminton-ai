"""Inference architecture for the TrackNetV3 eight-frame RGB checkpoint.

Adapted from https://github.com/qaz812345/TrackNetV3 (MIT, see LICENSE).
"""

from collections import OrderedDict
from functools import lru_cache
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


def _block(inputs: int, outputs: int, layers: int) -> nn.Sequential:
    block = nn.Sequential()
    for i in range(layers):
        conv = nn.Sequential(
            OrderedDict(
                conv=nn.Conv2d(inputs if i == 0 else outputs, outputs, 3, padding=1, bias=False),
                bn=nn.BatchNorm2d(outputs),
                relu=nn.ReLU(inplace=True),
            )
        )
        block.add_module(f"conv_{i + 1}", conv)
    return block


class TrackNet(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.down_block_1 = _block(27, 64, 2)
        self.down_block_2 = _block(64, 128, 2)
        self.down_block_3 = _block(128, 256, 3)
        self.bottleneck = _block(256, 512, 3)
        self.up_block_1 = _block(768, 256, 3)
        self.up_block_2 = _block(384, 128, 2)
        self.up_block_3 = _block(192, 64, 2)
        self.predictor = nn.Conv2d(64, 8, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        a = self.down_block_1(x)
        b = self.down_block_2(F.max_pool2d(a, 2))
        c = self.down_block_3(F.max_pool2d(b, 2))
        x = self.bottleneck(F.max_pool2d(c, 2))
        for up, skip in ((self.up_block_1, c), (self.up_block_2, b), (self.up_block_3, a)):
            x = up(torch.cat((F.interpolate(x, scale_factor=2), skip), dim=1))
        return torch.sigmoid(self.predictor(x))


@lru_cache(maxsize=1)
def load_model(weights: Path) -> TrackNet:
    model = TrackNet()
    checkpoint = torch.load(weights, map_location="cpu", weights_only=True)
    model.load_state_dict(checkpoint["model"])
    model.eval()
    for layer in model.modules():
        if hasattr(layer, "bn"):
            layer.conv = nn.utils.fuse_conv_bn_eval(layer.conv, layer.bn)
            layer.bn = nn.Identity()
    if torch.cuda.is_available():
        model = model.to("cuda", dtype=torch.float16)
    return model.to(memory_format=torch.channels_last)
