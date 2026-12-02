from pydantic import BaseModel


class ValidationIssue(BaseModel):
    loc: list[str | int]
    msg: str
    type: str


class RequestError(BaseModel):
    detail: str | list[ValidationIssue]
    code: str
